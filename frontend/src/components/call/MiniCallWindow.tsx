import React, { useState, useEffect, useRef } from 'react';
import {
  Mic, MicOff, Video, VideoOff, PhoneOff, Maximize2,
  ExternalLink, Columns, GripHorizontal
} from 'lucide-react';
import { useCall } from '../../context/CallContext';

export const MiniCallWindow: React.FC = () => {
  const {
    callState,
    callMode,
    viewMode,
    setViewMode,
    isMicMuted,
    isVideoOff,
    toggleMic,
    toggleCamera,
    endCall,
    togglePictureInPicture,
    localStream,
    participants,
    userName,
    callDuration,
  } = useCall();

  // Position & Drag state
  const [position, setPosition] = useState<{ x: number; y: number }>({
    x: Math.max(16, window.innerWidth - 304),
    y: Math.max(80, window.innerHeight - 196),
  });
  const [isDragging, setIsDragging] = useState(false);
  const dragOffsetRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const windowRef = useRef<HTMLDivElement | null>(null);
  const mainVideoRef = useRef<HTMLVideoElement | null>(null);
  const localPipRef = useRef<HTMLVideoElement | null>(null);

  // Remote peer (participants strictly contains remote peers only!)
  const remotePeer = participants.find(p => p.stream) || participants[0] || null;
  const hasRemoteVideo =
    !!remotePeer?.stream &&
    !remotePeer.isVideoOff &&
    remotePeer.stream.getVideoTracks().some(t => t.readyState === 'live');
  const hasLocalVideo =
    !!localStream &&
    !isVideoOff &&
    localStream.getVideoTracks().some(t => t.readyState === 'live');

  // Corner snap on resize
  useEffect(() => {
    const handleResize = () => {
      setPosition(prev => ({
        x: Math.min(Math.max(16, prev.x), window.innerWidth - 300),
        y: Math.min(Math.max(16, prev.y), window.innerHeight - 200),
      }));
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // Attach streams to video elements (audio is played by CallProvider's single RemoteAudioPlayer to prevent echo!)
  useEffect(() => {
    const mainEl = mainVideoRef.current;
    if (mainEl) {
      const targetStream = hasRemoteVideo
        ? remotePeer?.stream || null
        : hasLocalVideo
        ? localStream
        : null;
      if (targetStream && mainEl.srcObject !== targetStream) {
        mainEl.srcObject = targetStream;
        mainEl.play().catch(() => {});
      }
    }

    const pipEl = localPipRef.current;
    if (pipEl && hasRemoteVideo && hasLocalVideo && localStream) {
      if (pipEl.srcObject !== localStream) {
        pipEl.srcObject = localStream;
        pipEl.play().catch(() => {});
      }
    }
  }, [hasRemoteVideo, hasLocalVideo, remotePeer?.stream, localStream, viewMode, callState]);

  const handlePointerDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest('button')) return;
    setIsDragging(true);
    dragOffsetRef.current = {
      x: e.clientX - position.x,
      y: e.clientY - position.y,
    };
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!isDragging) return;
    const clampedX = Math.max(12, Math.min(window.innerWidth - 296, e.clientX - dragOffsetRef.current.x));
    const clampedY = Math.max(12, Math.min(window.innerHeight - 176, e.clientY - dragOffsetRef.current.y));
    setPosition({ x: clampedX, y: clampedY });
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    if (!isDragging) return;
    setIsDragging(false);
    try {
      (e.target as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {}

    const midX = window.innerWidth / 2;
    const midY = window.innerHeight / 2;
    const snapX = position.x < midX ? 24 : window.innerWidth - 304;
    const snapY = position.y < midY ? 80 : window.innerHeight - 196;
    setPosition({ x: snapX, y: snapY });
  };

  if (callState === 'idle' || callMode !== 'video' || viewMode !== 'mini') {
    return null;
  }

  const formatDuration = (seconds: number) => {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  };

  return (
    <div
      ref={windowRef}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      style={{
        transform: `translate3d(${position.x}px, ${position.y}px, 0)`,
        touchAction: 'none',
      }}
      className={`fixed top-0 left-0 w-[280px] h-[160px] z-50 rounded-2xl overflow-hidden shadow-2xl border border-purple-500/30 bg-[#12101b] group select-none transition-shadow ${
        isDragging ? 'cursor-grabbing scale-[1.02] shadow-purple-500/20' : 'cursor-grab'
      }`}
    >
      {hasRemoteVideo || hasLocalVideo ? (
        <div className="relative w-full h-full bg-black">
          {/* Main Video (muted here because CallProvider plays remote audio once cleanly!) */}
          <video
            ref={mainVideoRef}
            autoPlay
            playsInline
            muted
            className="w-full h-full object-cover"
          />

          {/* Self Camera PIP tile when remote peer video is showing */}
          {hasRemoteVideo && hasLocalVideo && (
            <div className="absolute top-2 right-2 w-20 h-14 rounded-lg overflow-hidden border border-purple-400/80 shadow-2xl bg-black z-10">
              <video
                ref={localPipRef}
                autoPlay
                playsInline
                muted
                className="w-full h-full object-cover"
              />
            </div>
          )}

          {/* Status badge */}
          <div className="absolute bottom-2 left-2 px-2 py-0.5 rounded-md bg-black/60 backdrop-blur-sm text-[10px] text-purple-200 font-medium flex items-center gap-1.5 group-hover:opacity-0 transition-opacity">
            <span className={`w-1.5 h-1.5 rounded-full ${remotePeer ? 'bg-emerald-400' : 'bg-amber-400 animate-pulse'}`} />
            <span>{remotePeer ? remotePeer.name : callState === 'calling' ? 'Calling...' : 'Waiting...'}</span>
          </div>
        </div>
      ) : (
        <div className="w-full h-full flex flex-col items-center justify-center bg-gradient-to-br from-[#1a1528] to-[#0c0a14] p-4 text-center">
          <div
            className={`w-14 h-14 rounded-full flex items-center justify-center text-lg font-bold text-white uppercase shadow-lg border-2 transition-all ${
              remotePeer?.isSpeaking
                ? 'border-emerald-400 ring-4 ring-emerald-500/40 animate-pulse'
                : 'border-purple-500/40'
            }`}
            style={{ backgroundColor: remotePeer?.color || '#7c3aed' }}
          >
            {(remotePeer?.name || userName).charAt(0)}
          </div>
          <span className="text-xs font-medium text-white/90 mt-2 truncate max-w-[200px]">
            {remotePeer ? remotePeer.name : callState === 'calling' ? 'Calling room...' : `${userName} (Camera off)`}
          </span>
          <span className="text-[10px] text-white/40 font-mono mt-0.5">
            {formatDuration(callDuration)}
          </span>
        </div>
      )}

      {/* Top Drag Handle & Quick Actions */}
      <div className="absolute top-0 inset-x-0 p-2 bg-gradient-to-b from-black/80 via-black/40 to-transparent flex items-center justify-between opacity-0 group-hover:opacity-100 transition-opacity">
        <div className="flex items-center gap-1.5 text-white/70 text-[10px] font-mono px-2 py-0.5 rounded bg-black/50 backdrop-blur-sm">
          <GripHorizontal className="w-3 h-3" />
          <span>{formatDuration(callDuration)}</span>
        </div>

        <div className="flex items-center gap-1">
          <button
            onClick={() => togglePictureInPicture(mainVideoRef.current)}
            className="p-1 rounded bg-black/60 hover:bg-white/20 text-white/80 hover:text-white transition cursor-pointer"
            title="Picture-in-Picture (Pop out window)"
          >
            <ExternalLink className="w-3.5 h-3.5" />
          </button>

          <button
            onClick={() => setViewMode('docked')}
            className="p-1 rounded bg-black/60 hover:bg-white/20 text-white/80 hover:text-white transition cursor-pointer"
            title="Dock call into side panel"
          >
            <Columns className="w-3.5 h-3.5" />
          </button>

          <button
            onClick={() => setViewMode('fullscreen')}
            className="p-1 rounded bg-black/60 hover:bg-white/20 text-white/80 hover:text-white transition cursor-pointer"
            title="Expand to Fullscreen"
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Bottom Floating Hover Controls */}
      <div className="absolute bottom-0 inset-x-0 p-2 bg-gradient-to-t from-black/90 via-black/50 to-transparent flex items-center justify-center gap-2 opacity-0 group-hover:opacity-100 transition-opacity">
        <button
          onClick={toggleMic}
          className={`p-2 rounded-xl text-white transition cursor-pointer ${
            isMicMuted ? 'bg-rose-600 hover:bg-rose-500' : 'bg-white/20 hover:bg-white/30'
          }`}
          title={isMicMuted ? 'Unmute microphone' : 'Mute microphone'}
        >
          {isMicMuted ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
        </button>

        <button
          onClick={toggleCamera}
          className={`p-2 rounded-xl text-white transition cursor-pointer ${
            isVideoOff ? 'bg-rose-600 hover:bg-rose-500' : 'bg-white/20 hover:bg-white/30'
          }`}
          title={isVideoOff ? 'Turn camera on' : 'Turn camera off'}
        >
          {isVideoOff ? <VideoOff className="w-3.5 h-3.5" /> : <Video className="w-3.5 h-3.5" />}
        </button>

        <button
          onClick={() => endCall(true)}
          className="p-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white transition shadow-lg shadow-rose-900/40 cursor-pointer"
          title="Leave Call"
        >
          <PhoneOff className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};
