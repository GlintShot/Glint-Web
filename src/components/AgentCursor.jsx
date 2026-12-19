/**
 * Copilot agent cursors - tip-aligned Glint pointers (visible only while the agent acts).
 * A lone leader carries two trailing wing cursors; board-wide actions fan out one
 * cursor per target (see utils/agentCursors.js). Asset: /graphics/icons/agent-cursor.svg,
 * tip hotspot at (5, 2).
 */
import { useEffect, useState } from 'react';

const HOTSPOT_X = 5;
const HOTSPOT_Y = 2;
const CURSOR_SRC = '/graphics/icons/agent-cursor.svg';

export default function AgentCursors({ visible, cursors }) {
  if (!visible || !Array.isArray(cursors) || !cursors.length) return null;
  return cursors.map((cursor) => <AgentCursorGlyph key={cursor.id} {...cursor} />);
}

function AgentCursorGlyph({ x, y, label, busy, clicking, tone = 'lead' }) {
  const [tapBurst, setTapBurst] = useState(0);

  useEffect(() => {
    if (!clicking) return;
    setTapBurst((n) => n + 1);
  }, [clicking, x, y]);

  if (x == null || y == null) return null;

  const coreClass = [
    'glint-agent-cursor-core',
    busy ? 'is-busy' : '',
    clicking ? 'is-clicking' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      className={`glint-agent-cursor glint-agent-cursor--${tone} pointer-events-none fixed z-[80]`}
      style={{
        transform: `translate3d(${x - HOTSPOT_X}px, ${y - HOTSPOT_Y}px, 0)`,
      }}
      aria-hidden="true"
    >
      <div className={coreClass}>
        <img
          className="glint-agent-cursor-img"
          src={CURSOR_SRC}
          width={32}
          height={32}
          alt=""
          draggable={false}
        />
        <span className="glint-agent-cursor-glow" />
        <span className="glint-agent-cursor-ring" />
        {tapBurst > 0 ? (
          <span key={tapBurst} className="glint-agent-cursor-ripple" />
        ) : null}
      </div>
      {label ? <div className="glint-agent-cursor-label">{label}</div> : null}
    </div>
  );
}
