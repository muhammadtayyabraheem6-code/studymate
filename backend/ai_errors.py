"""The one error type the AI layer raises. Its message is written for the student."""

from __future__ import annotations


class AIError(Exception):
    """A problem the student should see as a readable message."""

    def __init__(self, message: str, status: int = 502):
        super().__init__(message)
        self.message = message
        self.status = status
