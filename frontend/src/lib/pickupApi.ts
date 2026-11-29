import { fetchBackend } from "./authApi";
import { compressPickupPhoto } from "./compressPhoto";

export type PickupOptions = {
    bins: { id: string; building: string | null; stream: string; containerSize: string | null }[];
    categories: { id: string; label: string }[];
    schedule: { id: number; binId: string; scheduledAt: number; driver: string | null }[];
};

export type PickupSubmission = {
    submission_id: string;
    dumpster_id: string;
    driver_name: string;
    employee_id: string | null;
    collected_at: string;
    fill_level: string;
    contaminated: boolean;
    contamination_category_id: string | null;
    status: string;
    notes: string | null;
    schedule_id: number | null;
};

async function readResponse(response: Response) {
    if (response.status === 404) throw new Error("The collection form is not available on the server yet. Deploy the latest backend, then retry.");
    if (response.status === 401 || response.status === 403) throw new Error("The server is still requiring sign-in for this form. Deploy the latest backend to enable public submissions.");
    if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        const detail = body.detail;
        throw new Error(typeof detail === "string" ? detail
            : Array.isArray(detail) ? detail.map((item: { msg: string }) => item.msg).join(" ")
                : "Could not save the collection. Please retry.");
    }
    return response.json();
}

export async function fetchPickupOptions(signal?: AbortSignal): Promise<PickupOptions> {
    return readResponse(await fetchBackend("/pickups/options", {
        signal, cache: "no-store",
    }, 30_000));
}

export async function savePickup(entry: PickupSubmission, photo: File | null = null): Promise<{ id: string; saved: boolean }> {
    const body = new FormData();
    body.append("entry", JSON.stringify(entry));
    if (photo) body.append("photo", await compressPickupPhoto(photo));
    return readResponse(await fetchBackend("/pickups", {
        method: "POST",
        body, cache: "no-store",
    }, 30_000));
}
