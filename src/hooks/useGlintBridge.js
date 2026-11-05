import { useState, useRef, useCallback, useEffect } from 'react';

const WS_URL = 'ws://localhost:7700';
const STORAGE_KEY = 'glint_bridge_token';

function isBrowserUrl(u) {
  return (
    typeof u === 'string' &&
    (u.startsWith('data:') ||
      u.startsWith('blob:') ||
      u.startsWith('http://') ||
      u.startsWith('https://'))
  );
}

export function useGLINTBridge() {
  const [connected, setConnected] = useState(false);
  const [pairing, setPairing] = useState(false);
  const [error, setError] = useState(null);
  const [screenshots, setScreenshots] = useState([]);
  const [devices, setDevices] = useState([]);
  const [streaming, setStreaming] = useState(false);
  const [liveFrame, setLiveFrame] = useState(null);
  const wsRef = useRef(null);
  const connectedRef = useRef(false);
  const streamingRef = useRef(false);
  const tokenRef = useRef(localStorage.getItem(STORAGE_KEY) || '');

  const connect = useCallback((token) => {
    if (token) {
      tokenRef.current = token;
      localStorage.setItem(STORAGE_KEY, token);
    }

    if (wsRef.current) {
      wsRef.current.close();
    }

    setPairing(true);
    setError(null);
    setStreaming(false);
    streamingRef.current = false;
    setLiveFrame(null);

    const ws = new WebSocket(WS_URL);
    wsRef.current = ws;

    ws.onopen = () => {
      ws.send(JSON.stringify({ action: 'pair', token: tokenRef.current }));
    };

    ws.onmessage = (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }

      if (msg.type === 'paired' && msg.success) {
        connectedRef.current = true;
        setConnected(true);
        setPairing(false);
        setError(null);
        return;
      }

      if (msg.type === 'error' && !connectedRef.current) {
        setPairing(false);
        setError(msg.message || 'Pairing failed');
        ws.close();
        return;
      }

      if (msg.type === 'error' && msg.message) {
        setError(msg.message);
        return;
      }

      if (msg.type === 'stream_started') {
        streamingRef.current = true;
        setStreaming(true);
        setError(null);
        return;
      }

      if (msg.type === 'stream_stopped') {
        streamingRef.current = false;
        setStreaming(false);
        return;
      }

      if (msg.type === 'live_frame') {
        if (isBrowserUrl(msg.data_url)) setLiveFrame(msg.data_url);
        return;
      }

      if (msg.type === 'screenshot') {
        if (isBrowserUrl(msg.data_url)) {
          setScreenshots((prev) => [...prev, msg.data_url]);
          setError(null);
        } else {
          setError('Bridge sent no image data. Update Glint Bridge and capture again.');
        }
      } else if (msg.type === 'batch_result' || msg.type === 'crawl_result') {
        const urls = (msg.data_urls || []).filter(isBrowserUrl);
        if (urls.length) setScreenshots((prev) => [...prev, ...urls]);
        else setError('Bridge sent no image data. Update Glint Bridge and capture again.');
      } else if (msg.type === 'devices') {
        setDevices([...msg.usb, ...msg.wifi]);
      }
    };

    ws.onclose = () => {
      connectedRef.current = false;
      streamingRef.current = false;
      setConnected(false);
      setPairing(false);
      setStreaming(false);
    };

    ws.onerror = () => {
      connectedRef.current = false;
      streamingRef.current = false;
      setConnected(false);
      setPairing(false);
      setStreaming(false);
      setError('Cannot reach Glint Bridge. Is it running?');
    };
  }, []);

  useEffect(() => {
    connect();
    return () => wsRef.current?.close();
  }, [connect]);

  const send = useCallback((data) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(data));
    }
  }, []);

  const captureSingle = useCallback(() => send({ action: 'capture_single' }), [send]);
  const captureBatch = useCallback((count = 5) => send({ action: 'capture_batch', count }), [send]);
  const crawlApp = useCallback(
    (pkg, maxScreens = 20) => send({ action: 'crawl', package: pkg, max_screens: maxScreens }),
    [send],
  );
  const getSession = useCallback(() => send({ action: 'get_session' }), [send]);
  const listDevices = useCallback(() => send({ action: 'list_devices' }), [send]);
  const connectWifi = useCallback(
    (ip, port = 5555) => send({ action: 'connect_wifi', ip, port }),
    [send],
  );

  const startStream = useCallback(
    (opts = {}) => {
      setError(null);
      send({
        action: 'stream_start',
        serial: opts.serial || undefined,
        interval: opts.interval,
        max_width: opts.maxWidth,
        quality: opts.quality,
      });
    },
    [send],
  );

  const stopStream = useCallback(() => {
    send({ action: 'stream_stop' });
    streamingRef.current = false;
    setStreaming(false);
  }, [send]);

  /** Full-res PNG snap into the board (same path as Capture from Device). */
  const snap = useCallback(() => {
    captureSingle();
  }, [captureSingle]);

  return {
    connected,
    pairing,
    error,
    screenshots,
    devices,
    streaming,
    liveFrame,
    connect,
    captureSingle,
    captureBatch,
    crawlApp,
    getSession,
    listDevices,
    connectWifi,
    startStream,
    stopStream,
    snap,
  };
}
