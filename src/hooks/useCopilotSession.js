import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createCopilotSession, installCopilotBridge } from '../utils/copilotSession.js';

/**
 * Bind a Copilot session to the live Editor canvas map.
 */
export function useCopilotSession({ onDirty, getMeta, ...ctx }) {
  const [ui, setUi] = useState(() => ({
    enabled: false,
    paused: true,
    generation: 0,
    status: null,
    link: 'offline',
  }));

  const ctxRef = useRef({});
  ctxRef.current = ctx;

  const metaRef = useRef(getMeta);
  metaRef.current = getMeta;

  const session = useMemo(
    () =>
      createCopilotSession({
        getCtx: () => ctxRef.current,
        onDirty,
        getMeta: () => metaRef.current?.() || {},
      }),
    [onDirty],
  );

  // Sync UI with session (including sessionStorage restore on mount).
  useEffect(() => {
    const sync = () => {
      setUi({
        enabled: session.enabled,
        paused: session.paused,
        generation: session.generation,
        status: session.status,
        link: session.link,
      });
    };
    sync();
    const unsub = session.subscribe(sync);
    const uninstall = installCopilotBridge(session);
    return () => {
      unsub();
      uninstall();
    };
  }, [session]);

  const enable = useCallback(() => session.enable(), [session]);
  const disable = useCallback(() => session.disable(), [session]);
  const pause = useCallback(() => session.pause(), [session]);
  const resume = useCallback(() => session.resume(), [session]);
  const bump = useCallback((reason) => session.bump(reason), [session]);
  const dispatch = useCallback(
    (op, args, opts) => session.dispatch(op, args, opts),
    [session],
  );
  const getEditorState = useCallback(() => session.getEditorState(), [session]);

  return {
    ...ui,
    enable,
    disable,
    pause,
    resume,
    bump,
    dispatch,
    getEditorState,
    session,
  };
}
