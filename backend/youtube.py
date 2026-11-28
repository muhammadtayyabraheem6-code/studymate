"""YouTube transcripts: youtube-transcript-api first, yt-dlp subtitles as a fallback."""

from __future__ import annotations

import json
import re
import urllib.parse
import urllib.request
from dataclasses import dataclass

ID_RE = re.compile(r"(?:v=|youtu\.be/|embed/|shorts/|live/|/v/)([\w-]{11})")
LANGS = ["en", "en-US", "en-GB", "ur", "hi", "ar", "es", "fr", "de"]


class YouTubeError(Exception):
    def __init__(self, message: str, status: int = 422):
        super().__init__(message)
        self.message = message
        self.status = status


@dataclass
class Video:
    video_id: str
    title: str | None
    text: str
    via: str


def video_id(url: str) -> str:
    url = (url or "").strip()
    m = ID_RE.search(url)
    if m:
        return m.group(1)
    if re.fullmatch(r"[\w-]{11}", url):
        return url
    raise YouTubeError("That does not look like a YouTube link.", 400)


def fetch(url: str) -> Video:
    """Blocking: run it in a thread."""
    vid = video_id(url)
    try:
        text, via = _with_library(vid), "youtube-transcript-api"
    except Exception as first:  # noqa: BLE001
        try:
            text, via = _with_ytdlp(vid), "yt-dlp"
        except Exception:  # noqa: BLE001
            raise YouTubeError(explain(first)) from first
    if not text.strip():
        raise YouTubeError("The transcript of this video is empty.")
    return Video(video_id=vid, title=_title(vid), text=text, via=via)


def _with_library(vid: str) -> str:
    from youtube_transcript_api import NoTranscriptFound, YouTubeTranscriptApi

    listing = YouTubeTranscriptApi().list(vid)
    try:
        transcript = listing.find_transcript(LANGS)
    except NoTranscriptFound:
        transcript = next(iter(listing), None)
        if transcript is None:
            raise
    fetched = transcript.fetch()
    return " ".join(s.text.strip() for s in fetched if s.text.strip())


def _with_ytdlp(vid: str) -> str:
    import yt_dlp

    opts = {
        "skip_download": True,
        "writesubtitles": True,
        "writeautomaticsub": True,
        "subtitleslangs": LANGS,
        "quiet": True,
        "no_warnings": True,
    }
    with yt_dlp.YoutubeDL(opts) as ydl:
        info = ydl.extract_info(f"https://www.youtube.com/watch?v={vid}", download=False)

    tracks = info.get("subtitles") or {}
    auto = info.get("automatic_captions") or {}
    choice = next((tracks[l] for l in LANGS if l in tracks), None) or next(
        (auto[l] for l in LANGS if l in auto), None
    )
    choice = choice or next(iter(tracks.values()), None) or next(iter(auto.values()), None)
    if not choice:
        raise RuntimeError("No subtitles available")
    fmt = next((t for t in choice if t.get("ext") == "json3"), choice[0])
    with urllib.request.urlopen(fmt["url"], timeout=20) as r:
        raw = r.read().decode("utf-8", errors="ignore")
    try:
        events = json.loads(raw).get("events", [])
        text = "".join(seg.get("utf8", "") for e in events for seg in (e.get("segs") or []))
    except ValueError:
        text = re.sub(r"<[^>]+>|\d{2}:\d{2}:\d{2}[.,]\d{3} --> .*", " ", raw)
    return " ".join(text.split())


def _title(vid: str) -> str | None:
    q = urllib.parse.urlencode({"url": f"https://www.youtube.com/watch?v={vid}", "format": "json"})
    try:
        with urllib.request.urlopen(f"https://www.youtube.com/oembed?{q}", timeout=6) as r:
            return (json.loads(r.read().decode("utf-8")).get("title") or "").strip() or None
    except Exception:  # noqa: BLE001 - the title is a nice-to-have
        return None


def explain(err: Exception) -> str:
    """Turn a transcript error into something the student can act on."""
    name = type(err).__name__.lower()
    msg = str(err).lower()
    if "blocked" in name or "ipblocked" in name or "requestblocked" in name or "too many requests" in msg:
        return (
            "YouTube is blocking transcript requests from this network (common on cloud servers "
            "and some university networks). Try again from home Wi-Fi or mobile data, or upload "
            "the lecture as a file instead."
        )
    if "disabled" in name or "disabled" in msg:
        return "The uploader turned off captions for this video, so there is no transcript to read."
    if "notranscript" in name or "no transcript" in msg:
        return "This video has no captions in any language."
    if "agerestricted" in name:
        return "This video is age-restricted, so its transcript cannot be read."
    if "unavailable" in name or "unplayable" in name or "unavailable" in msg:
        return "This video is unavailable (removed, private or blocked in your region)."
    if "invalidvideoid" in name:
        return "That does not look like a valid YouTube video."
    if "connection" in msg or "resolve" in msg or "timed out" in msg:
        return "Could not reach YouTube. Check your internet connection and try again."
    return f"Could not read the transcript of this video ({type(err).__name__})."
