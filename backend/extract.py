"""Turn an uploaded file into text. Documents are read locally; images, audio and scanned PDFs
are handed to Gemini by the caller (see kind_of)."""

from __future__ import annotations

import io

TEXT_EXT = {"txt", "md", "markdown", "csv", "tsv", "json", "html", "htm", "py", "js", "java", "c", "cpp", "sql"}
DOC_EXT = {"pdf", "docx", "pptx", "xlsx"}
IMAGE_MIME = {
    "png": "image/png",
    "jpg": "image/jpeg",
    "jpeg": "image/jpeg",
    "webp": "image/webp",
    "heic": "image/heic",
    "heif": "image/heif",
}
AUDIO_MIME = {
    "mp3": "audio/mp3",
    "wav": "audio/wav",
    "m4a": "audio/mp4",
    "aac": "audio/aac",
    "ogg": "audio/ogg",
    "oga": "audio/ogg",
    "opus": "audio/ogg",
    "webm": "audio/webm",
    "flac": "audio/flac",
    "aiff": "audio/aiff",
    "aif": "audio/aiff",
}
SCANNED_PDF_CHARS = 200  # less selectable text than this means the PDF is probably scanned


class ExtractError(Exception):
    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.message = message
        self.status = status


def extension(filename: str) -> str:
    return filename.lower().rsplit(".", 1)[-1] if "." in filename else ""


def kind_of(filename: str, content_type: str | None) -> tuple[str, str | None]:
    """("text" | "document" | "image" | "audio", mime or None)."""
    ext = extension(filename)
    ctype = (content_type or "").split(";")[0].strip().lower()
    if ext in AUDIO_MIME or ctype.startswith("audio/"):
        mime = AUDIO_MIME.get(ext) or {"audio/x-m4a": "audio/mp4", "audio/mpeg": "audio/mp3"}.get(ctype, ctype)
        return "audio", mime
    if ext in IMAGE_MIME:
        return "image", IMAGE_MIME[ext]
    if ext in DOC_EXT:
        return "document", None
    if ext in TEXT_EXT or ctype.startswith("text/"):
        return "text", None
    raise ExtractError(
        f"This file type (.{ext or '?'}) is not supported. Use PDF, Word, PowerPoint, Excel, "
        "text, an image, or an audio recording."
    )


def decode_text(data: bytes) -> str:
    if data[:2] in (b"\xff\xfe", b"\xfe\xff"):
        try:
            return data.decode("utf-16")
        except UnicodeDecodeError:
            pass
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError:
        return data.decode("cp1252", errors="replace")


def document_text(data: bytes, filename: str) -> str:
    ext = extension(filename)
    try:
        if ext == "pdf":
            return _pdf(data)
        if ext == "docx":
            return _docx(data)
        if ext == "pptx":
            return _pptx(data)
        if ext == "xlsx":
            return _xlsx(data)
    except ExtractError:
        raise
    except Exception as exc:  # noqa: BLE001 - corrupt files raise all kinds of errors
        raise ExtractError(f"Could not read this .{ext} file. Is it damaged? ({type(exc).__name__})") from exc
    raise ExtractError(f"Unsupported document type: .{ext}")


def _pdf(data: bytes) -> str:
    import pypdf

    reader = pypdf.PdfReader(io.BytesIO(data))
    if reader.is_encrypted:
        try:
            if not reader.decrypt(""):
                raise ExtractError("This PDF is password-protected. Remove the password and upload it again.")
        except ExtractError:
            raise
        except Exception as exc:  # noqa: BLE001
            raise ExtractError("This PDF is password-protected. Remove the password and upload it again.") from exc
    pages = []
    for i, page in enumerate(reader.pages, 1):
        text = (page.extract_text() or "").strip()
        if text:
            pages.append(f"[Page {i}]\n{text}")
    return "\n\n".join(pages)


def _docx(data: bytes) -> str:
    import docx

    document = docx.Document(io.BytesIO(data))
    out = [p.text for p in document.paragraphs if p.text.strip()]
    for table in document.tables:
        for row in table.rows:
            cells = [c.text.strip() for c in row.cells]
            if any(cells):
                out.append(" | ".join(cells))
    return "\n".join(out)


def _pptx(data: bytes) -> str:
    from pptx import Presentation

    deck = Presentation(io.BytesIO(data))
    slides = []
    for i, slide in enumerate(deck.slides, 1):
        lines = []
        for shape in slide.shapes:
            if getattr(shape, "has_text_frame", False) and shape.text_frame.text.strip():
                lines.append(shape.text_frame.text.strip())
            if getattr(shape, "has_table", False):
                for row in shape.table.rows:
                    cells = [c.text.strip() for c in row.cells]
                    if any(cells):
                        lines.append(" | ".join(cells))
        if slide.has_notes_slide:
            notes = slide.notes_slide.notes_text_frame.text.strip()
            if notes:
                lines.append(f"Speaker notes: {notes}")
        if lines:
            slides.append(f"[Slide {i}]\n" + "\n".join(lines))
    return "\n\n".join(slides)


def _xlsx(data: bytes) -> str:
    import openpyxl

    book = openpyxl.load_workbook(io.BytesIO(data), data_only=True, read_only=True)
    out = []
    for sheet in book.worksheets:
        rows = []
        for row in sheet.iter_rows(values_only=True):
            cells = [str(c) for c in row if c is not None and str(c).strip()]
            if cells:
                rows.append(" | ".join(cells))
        if rows:
            out.append(f"[Sheet {sheet.title}]\n" + "\n".join(rows))
    book.close()
    return "\n\n".join(out)
