"use client";

import { useState } from "react";

export default function PhotoThumb({ url }: { url: string | null }) {
    const [failedUrl, setFailedUrl] = useState<string | null>(null);
    if (!url || url === failedUrl || !/^https?:\/\//i.test(url)) return <span className="muted">No photo</span>;
    return <a className="thumb" href={url} target="_blank" rel="noopener noreferrer" aria-label="Open collection photo">
        {/* Existing photo links may use any host; load them directly without the image proxy. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={url} alt="Bin at collection" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailedUrl(url)} />
    </a>;
}
