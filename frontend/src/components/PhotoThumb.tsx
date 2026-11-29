"use client";

import { useEffect, useId, useRef, useState } from "react";

export default function PhotoThumb({ url }: { url: string | null }) {
    const [failedUrl, setFailedUrl] = useState<string | null>(null);
    const [open, setOpen] = useState(false);
    const dialog = useRef<HTMLDialogElement>(null);
    const titleId = useId();

    useEffect(() => {
        if (!open) return;
        const previousOverflow = document.body.style.overflow;
        document.body.style.overflow = "hidden";
        return () => { document.body.style.overflow = previousOverflow; };
    }, [open]);

    if (!url || url === failedUrl || !/^https?:\/\//i.test(url)) return <span className="muted">No photo</span>;
    return <>
        <button className="thumb photo-trigger" type="button" aria-label="View collection photo" aria-haspopup="dialog"
            onClick={() => { dialog.current?.showModal(); setOpen(true); }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={url} alt="Bin at collection" loading="lazy" referrerPolicy="no-referrer" onError={() => { dialog.current?.close(); setOpen(false); setFailedUrl(url); }} />
        </button>
        <dialog ref={dialog} className="photo-dialog" aria-labelledby={titleId} onClose={() => setOpen(false)}
            onClick={(event) => {
                if (event.target !== event.currentTarget) return;
                const bounds = event.currentTarget.getBoundingClientRect();
                if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) {
                    dialog.current?.close();
                }
            }}>
            <div className="photo-dialog-header"><h2 id={titleId}>Collection photo</h2>
                <button className="btn" type="button" autoFocus onClick={() => dialog.current?.close()}>Close</button>
            </div>
            {open && <>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img className="photo-dialog-image" src={url} alt="Bin at collection, enlarged" referrerPolicy="no-referrer" />
            </>}
        </dialog>
    </>;
}
