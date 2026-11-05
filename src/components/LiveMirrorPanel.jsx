import { Camera, Radio, Square } from 'lucide-react';

/**
 * Bridge live mirror: preview the paired phone/emulator, Snap full-res into board frames.
 */
export default function LiveMirrorPanel({
  connected,
  streaming,
  liveFrame,
  error,
  onStart,
  onStop,
  onSnap,
}) {
  if (!connected) return null;

  return (
    <div className="space-y-2">
      <h3 className="font-semibold text-glint-text-secondary text-[10px] uppercase tracking-wider">
        Live device
      </h3>
      <div
        className="relative w-full overflow-hidden rounded-xl border border-glint-border bg-glint-surface-2"
        style={{ aspectRatio: '9 / 19' }}
      >
        {liveFrame ? (
          <img
            src={liveFrame}
            alt="Live device mirror"
            className="absolute inset-0 h-full w-full object-contain"
            draggable={false}
          />
        ) : (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 px-3 text-center">
            <Radio size={18} className="text-glint-text-tertiary" />
            <p className="text-[11px] text-glint-text-tertiary leading-snug">
              {streaming ? 'Waiting for frames…' : 'Start live to mirror your phone or emulator'}
            </p>
          </div>
        )}
        {streaming && (
          <span className="absolute top-2 left-2 inline-flex items-center gap-1 rounded-full bg-red-500/90 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-white">
            <span className="h-1.5 w-1.5 rounded-full bg-white animate-pulse" />
            Live
          </span>
        )}
      </div>

      {error && (
        <p className="text-[10px] text-red-500 leading-snug">{error}</p>
      )}

      <div className="flex gap-1.5">
        {streaming ? (
          <button
            type="button"
            onClick={onStop}
            className="flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold border border-glint-border-strong text-glint-text hover:bg-glint-surface-2"
          >
            <Square size={12} fill="currentColor" />
            Stop
          </button>
        ) : (
          <button
            type="button"
            onClick={onStart}
            className="flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold border border-glint-accent/50 text-glint-accent hover:bg-glint-accent/10"
          >
            <Radio size={12} />
            Start live
          </button>
        )}
        <button
          type="button"
          onClick={onSnap}
          title="Full-resolution capture into the next board frame"
          className="flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold glint-btn-primary"
        >
          <Camera size={12} />
          Snap
        </button>
      </div>
      <p className="text-[10px] text-glint-text-tertiary leading-snug">
        Live is a preview. Snap grabs a full PNG into your frames (same as Capture from Device).
      </p>
    </div>
  );
}
