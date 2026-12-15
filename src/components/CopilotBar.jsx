import { Bot, Pause, Play, X } from 'lucide-react';

/**
 * Compact Copilot control: Allow agent -> waiting/live status + play/pause + close.
 * No board code: the agent auto-targets the tab the user is working in.
 */
export default function CopilotBar({
  enabled,
  paused,
  link = 'offline',
  status,
  onEnable,
  onDisable,
  onPause,
  onResume,
}) {
  const busy = status?.phase === 'select' || status?.phase === 'apply';
  const connected = link === 'connected';
  const label = !connected
    ? 'Waiting for agent'
    : paused
      ? 'Paused'
      : busy
        ? status?.label || 'Working'
        : 'Live';
  const hint = !connected
    ? 'Allow agent is on - start your coding agent (Glint MCP) and this tab connects automatically'
    : paused
      ? 'Paused - you have control; press Play to let the agent continue'
      : 'Agent connected on this tab - press Pause to take over';

  if (!enabled) {
    return (
      <button
        type="button"
        onClick={onEnable}
        className="pointer-events-auto group inline-flex items-center gap-2 rounded-full border border-glint-border/80 bg-glint-surface/95 backdrop-blur-md pl-1.5 pr-3.5 py-1.5 shadow-[0_8px_30px_rgba(0,0,0,0.12)] hover:border-glint-accent/50 hover:shadow-[0_8px_30px_rgba(201,162,39,0.18)] transition-all"
        title="Let your coding agent drive this board with you - no code needed"
      >
        <span className="flex h-7 w-7 items-center justify-center rounded-full bg-glint-accent text-glint-text-on-accent shadow-sm">
          <Bot size={14} strokeWidth={2.25} />
        </span>
        <span className="text-[12px] font-semibold tracking-tight text-glint-text">
          Allow agent
        </span>
      </button>
    );
  }

  const iconClass = paused || !connected
    ? 'bg-glint-surface-2 text-glint-text-secondary'
    : busy
      ? 'bg-glint-accent-muted text-glint-accent animate-pulse'
      : 'bg-glint-accent-muted text-glint-accent';

  return (
    <div
      className="pointer-events-auto inline-flex max-w-[min(92vw,22rem)] items-center gap-1 rounded-full border border-glint-border/80 bg-glint-surface/95 backdrop-blur-md p-1 shadow-[0_8px_30px_rgba(0,0,0,0.12)]"
      title={hint}
    >
      <span
        className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${iconClass}`}
        aria-hidden
      >
        <Bot size={14} strokeWidth={2.25} />
      </span>

      <span
        className="min-w-0 flex-1 truncate px-1.5 text-[12px] font-semibold tracking-tight text-glint-text"
        aria-live="polite"
      >
        {label}
      </span>

      <span className="mx-0.5 h-4 w-px shrink-0 bg-glint-border/80" aria-hidden />

      {paused ? (
        <IconBtn onClick={onResume} title="Resume agent" label="Play">
          <Play size={14} fill="currentColor" />
        </IconBtn>
      ) : (
        <IconBtn onClick={onPause} title="Pause - you take over" label="Pause">
          <Pause size={14} fill="currentColor" />
        </IconBtn>
      )}

      <IconBtn onClick={onDisable} title="Disconnect agent" label="Close" danger>
        <X size={14} strokeWidth={2.25} />
      </IconBtn>
    </div>
  );
}

function IconBtn({ onClick, title, label, children, danger = false }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={title}
      className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition-colors ${
        danger
          ? 'text-glint-text-tertiary hover:bg-red-500/10 hover:text-red-500'
          : 'text-glint-text-secondary hover:bg-glint-surface-2 hover:text-glint-text'
      }`}
    >
      {children}
    </button>
  );
}
