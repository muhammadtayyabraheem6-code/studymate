"""Accounts: argon2 password hashes, JWT bearer tokens, and the current_user dependency."""

from __future__ import annotations

import re
from datetime import datetime, timedelta, timezone

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

import usage
from config import Settings
from db import get_db
from models import User, utcnow
from serializers import user_out

router = APIRouter(prefix="/api/auth", tags=["auth"])
hasher = PasswordHasher()
bearer = HTTPBearer(auto_error=False)
EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
# Verifying against this when the email is unknown keeps login timing the same either way.
_DUMMY_HASH = hasher.hash("studymate-timing-guard")
BLOCKED = "This account is blocked. Ask the StudyMate admin."
SEEN_STEP = timedelta(minutes=5)  # how often "last seen" is written for an account in use


# ------------------------------------------------------------------ helpers


def make_token(request: Request, user: User) -> str:
    settings = request.app.state.settings
    now = datetime.now(timezone.utc)
    payload = {
        "sub": str(user.id),
        "tv": user.token_version,
        "iat": now,
        "exp": now + timedelta(days=settings.jwt_days),
    }
    return jwt.encode(payload, settings.jwt_secret, algorithm="HS256")


def _unauthorized(message: str = "Please log in again.") -> HTTPException:
    return HTTPException(401, message, headers={"WWW-Authenticate": "Bearer"})


def current_user(
    request: Request,
    creds: HTTPAuthorizationCredentials | None = Depends(bearer),
    db: Session = Depends(get_db),
) -> User:
    if creds is None or not creds.credentials:
        raise _unauthorized("Log in to continue.")
    try:
        payload = jwt.decode(
            creds.credentials,
            request.app.state.settings.jwt_secret,
            algorithms=["HS256"],
            options={"require": ["exp", "sub"]},
        )
        user_id = int(payload["sub"])
    except (jwt.PyJWTError, ValueError, KeyError):
        raise _unauthorized() from None
    user = db.get(User, user_id)
    if user is None:
        raise _unauthorized()
    if user.blocked_at is not None:
        raise _unauthorized(BLOCKED)
    if payload.get("tv", 0) != user.token_version:
        raise _unauthorized()
    usage.set_user(user.id)  # AI requests made for this request are counted for this student
    _seen(db, user)
    return user


def _seen(db: Session, user: User) -> None:
    """Note when the account was last used, at most every few minutes (the admin page shows it)."""
    now = utcnow()
    if user.last_seen_at is None or now - user.last_seen_at > SEEN_STEP:
        user.last_seen_at = now
        try:
            db.commit()
        except Exception:  # noqa: BLE001 - bookkeeping only; the request goes on
            db.rollback()


def is_admin(db: Session, settings: Settings, user: User) -> bool:
    """Admins are the emails in ADMIN_EMAILS. Without that list, the oldest account is the admin:
    on your own laptop, that is you."""
    if settings.admin_emails:
        return user.email.lower() in settings.admin_emails
    return user.id == db.scalar(select(func.min(User.id)))


def account_out(request: Request, db: Session, user: User) -> dict:
    """The user, plus whether they may open the admin page."""
    return {**user_out(user), "is_admin": is_admin(db, request.app.state.settings, user)}


def _check_password(user: User | None, password: str, db: Session) -> bool:
    try:
        hasher.verify(user.password_hash if user else _DUMMY_HASH, password)
    except (VerificationError, InvalidHashError):
        return False
    if user is None:
        return False
    if hasher.check_needs_rehash(user.password_hash):
        user.password_hash = hasher.hash(password)
        db.commit()
    return True


def _auth_response(request: Request, user: User) -> dict:
    return {"token": make_token(request, user), "user": user_out(user)}


# ------------------------------------------------------------------ bodies


class SignupIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    email: str = Field(max_length=254)
    password: str = Field(min_length=8, max_length=200)


class LoginIn(BaseModel):
    email: str = Field(max_length=254)
    password: str = Field(max_length=200)


class ProfileIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)


class PasswordIn(BaseModel):
    current_password: str = Field(max_length=200)
    new_password: str = Field(min_length=8, max_length=200)


class ConfirmIn(BaseModel):
    password: str = Field(max_length=200)


# ------------------------------------------------------------------ routes


@router.post("/signup", status_code=201)
def signup(body: SignupIn, request: Request, db: Session = Depends(get_db)):
    email = body.email.strip().lower()
    name = " ".join(body.name.split())
    if not EMAIL.match(email):
        raise HTTPException(422, "Enter a valid email address.")
    if not name:
        raise HTTPException(422, "Enter your name.")
    if db.scalar(select(User.id).where(User.email == email)):
        raise HTTPException(409, "This email already has an account. Log in instead.")
    user = User(name=name, email=email, password_hash=hasher.hash(body.password))
    db.add(user)
    db.commit()
    return _auth_response(request, user)


@router.post("/login")
def login(body: LoginIn, request: Request, db: Session = Depends(get_db)):
    user = db.scalar(select(User).where(User.email == body.email.strip().lower()))
    if not _check_password(user, body.password, db):
        raise HTTPException(401, "Wrong email or password.")
    if user.blocked_at is not None:
        raise HTTPException(403, BLOCKED)
    return _auth_response(request, user)


@router.get("/me")
def me(request: Request, user: User = Depends(current_user), db: Session = Depends(get_db)):
    return {"user": account_out(request, db, user)}


@router.patch("/me")
def update_me(body: ProfileIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    name = " ".join(body.name.split())
    if not name:
        raise HTTPException(422, "Enter your name.")
    user.name = name
    db.commit()
    return {"user": user_out(user)}


@router.post("/password")
def change_password(
    body: PasswordIn, request: Request, user: User = Depends(current_user), db: Session = Depends(get_db)
):
    if not _check_password(user, body.current_password, db):
        raise HTTPException(403, "Your current password is not correct.")
    user.password_hash = hasher.hash(body.new_password)
    user.token_version += 1  # logs out every other device
    db.commit()
    return _auth_response(request, user)


@router.post("/logout-all")
def logout_everywhere(request: Request, user: User = Depends(current_user), db: Session = Depends(get_db)):
    user.token_version += 1
    db.commit()
    return _auth_response(request, user)


@router.delete("/me")
def delete_account(body: ConfirmIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    if not _check_password(user, body.password, db):
        raise HTTPException(403, "Your password is not correct.")
    db.delete(user)
    db.commit()
    return {"deleted": True}
