export const MAX_SOURCE_PHOTO_BYTES = 25 * 1024 * 1024;
const MAX_UPLOAD_BYTES = 3 * 1024 * 1024;
const TARGET_BYTES = 1.5 * 1024 * 1024;
const preparedPhotos = new WeakMap<File, Promise<File>>();

/** Prepare locally before sending any bytes through the backend. */
export function compressPickupPhoto(file: File): Promise<File> {
    const cached = preparedPhotos.get(file);
    if (cached) return cached;
    const prepared = prepare(file).catch((error) => {
        preparedPhotos.delete(file);
        throw error;
    });
    preparedPhotos.set(file, prepared);
    return prepared;
}

async function prepare(file: File): Promise<File> {
    if (!file.size || file.size > MAX_SOURCE_PHOTO_BYTES) {
        throw new Error("Choose a photo up to 25 MB.");
    }
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
        throw new Error("Choose a JPG, JPEG, PNG, or WebP photo.");
    }

    const source = URL.createObjectURL(file);
    const image = new Image();
    try {
        image.src = source;
        try { await image.decode(); }
        catch { throw new Error("This photo could not be opened. Try another JPG, PNG, or WebP image."); }
        if (!image.naturalWidth || !image.naturalHeight || image.naturalWidth * image.naturalHeight > 60_000_000) {
            throw new Error("This image is too large to process. Choose a photo with a lower resolution.");
        }

        const scale = Math.min(1, 1600 / Math.max(image.naturalWidth, image.naturalHeight));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
        const context = canvas.getContext("2d");
        if (!context) throw new Error("Your browser could not prepare the photo. Please try another browser.");

        for (let attempt = 0; attempt < 4; attempt++) {
            context.fillStyle = "#fff";
            context.fillRect(0, 0, canvas.width, canvas.height);
            context.imageSmoothingQuality = "high";
            context.drawImage(image, 0, 0, canvas.width, canvas.height);
            const quality = attempt === 0 ? 0.85 : attempt === 1 ? 0.7 : 0.55;
            const blob = await new Promise<Blob>((resolve, reject) => {
                canvas.toBlob((result) => result ? resolve(result)
                    : reject(new Error("Could not compress this photo. Please choose another image.")), "image/jpeg", quality);
            });
            if (blob.size <= TARGET_BYTES || (attempt === 3 && blob.size <= MAX_UPLOAD_BYTES)) {
                return new File([blob], `${file.name.replace(/\.[^.]+$/, "") || "photo"}.jpg`, {
                    type: "image/jpeg", lastModified: file.lastModified,
                });
            }
            canvas.width = Math.max(1, Math.round(canvas.width * 0.75));
            canvas.height = Math.max(1, Math.round(canvas.height * 0.75));
        }
        throw new Error("This photo could not be compressed enough to upload. Please choose another image.");
    } finally {
        URL.revokeObjectURL(source);
        image.src = "";
    }
}
