/**
 * The upload state drawn over an attachment that is in the feed but still
 * uploading (instant attachment send, utils/attachmentSend.ts): a short label
 * while it is encrypted, then the percentage and a bar. Pointer events pass
 * through, so the picture underneath stays clickable.
 */
interface Props {
    /** 0 = encrypting / starting, 1-100 = progress. */
    pct: number;
    /** What to say at 0 (the composer's "encrypting" line). */
    label: string;
}

export function UploadProgressOverlay({ pct, label }: Props) {
    return (
        <div
            className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-1.5 rounded-xl bg-pure-black/55 pointer-events-none"
            style={{ backdropFilter: 'blur(2px)' }}
            role="status"
            aria-live="polite"
            data-upload-progress={pct}
        >
            {pct === 0 ? (
                <span className="px-2 text-center text-[10px] font-medium text-white/80 tracking-wide animate-pulse">{label}</span>
            ) : (
                <>
                    <span className="text-[12px] font-bold text-cl-lume-text tabular-nums">{pct}%</span>
                    <div className="w-14 h-1 rounded-full overflow-hidden bg-white/15">
                        <div className="h-full bg-cl-lume rounded-full transition-[width] duration-300 ease-out" style={{ width: `${pct}%` }} />
                    </div>
                </>
            )}
        </div>
    );
}
