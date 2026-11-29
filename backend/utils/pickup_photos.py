"""Private collection photo storage, with verified images and expiring view links."""
import hashlib
import io
import warnings

from fastapi import HTTPException
from PIL import Image, ImageOps, UnidentifiedImageError

BUCKET = "pickup-photos"
PREFIX = f"storage://{BUCKET}/"
MAX_PHOTO_BYTES = 3 * 1024 * 1024
Image.MAX_IMAGE_PIXELS = 25_000_000


def prepare_photo(content):
    if not content or len(content) > MAX_PHOTO_BYTES:
        raise HTTPException(413, "Choose a photo up to 3 MB.")
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(content)) as source:
                if source.format not in {"JPEG", "PNG", "WEBP"}:
                    raise HTTPException(422, "Choose a JPEG, PNG, or WebP photo.")
                source.load()
                image = ImageOps.exif_transpose(source).convert("RGB")
                image.thumbnail((1600, 1600))
                output = io.BytesIO()
                image.save(output, "JPEG", quality=85)
                return output.getvalue()
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError, Image.DecompressionBombWarning):
        raise HTTPException(422, "This file could not be read as a photo. Choose a JPEG, PNG, or WebP image.")


def upload_photo(client, submission_id, content):
    image = prepare_photo(content)
    path = f"{submission_id}/{hashlib.sha256(image).hexdigest()}.jpg"
    client.storage.from_(BUCKET).upload(path, image, {
        "content-type": "image/jpeg", "upsert": "true", "cache-control": "3600",
    })
    return PREFIX + path


def photo_view_urls(client, references):
    paths = sorted({ref[len(PREFIX):] for ref in references if isinstance(ref, str) and ref.startswith(PREFIX)})
    if not paths:
        return {}
    result = {}
    for offset in range(0, len(paths), 100):
        signed = client.storage.from_(BUCKET).create_signed_urls(paths[offset:offset + 100], 3600)
        for item in signed:
            if not item.get("error") and item.get("signedURL"):
                result[PREFIX + item["path"]] = item["signedURL"]
    return result
