import React, { createContext, useContext, useState, useEffect, useRef, useCallback } from 'react';
import { getIceServers } from '../lib/webrtc';
import { showToast } from '../components/common/ToastContainer';

export type CallState = 'idle' | 'calling' | 'incoming' | 'connected' | 'reconnecting';
export type CallMode = 'audio' | 'video';
export type CallViewMode = 'mini' | 'docked' | 'fullscreen' | 'hidden';

export interface Participant {
  id: string;
  name: string;
  color: string;
  isMuted: boolean;
  isVideoOff: boolean;
  isSpeaking: boolean;
  stream?: MediaStream | null;
  isScreenSharing?: boolean;
}

interface CallContextType {
  code: string;
  clientId: string;
  userName: string;
  callState: CallState;
  callMode: CallMode;
  viewMode: CallViewMode;
  callerName: string;
  isMicMuted: boolean;
  isVideoOff: boolean;
  isLocalSpeaking: boolean;
  isScreenSharing: boolean;
  callDuration: number;
  localStream: MediaStream | null;
  screenStream: MediaStream | null;
  /** Remote participants only (NEVER includes self). */
  participants: Participant[];
  activeSpeakerId: string | null;
  captionsEnabled: boolean;
  activeCaption: { speaker: string; text: string } | null;
  errorMessage: string | null;
  isPiPActive: boolean;

  // Actions
  setViewMode: (mode: CallViewMode) => void;
  startCall: (mode: CallMode) => Promise<void>;
  acceptCall: () => Promise<void>;
  declineCall: () => void;
  endCall: (notifyPeer?: boolean) => void;
  toggleMic: () => void;
  toggleCamera: () => void;
  toggleScreenShare: () => Promise<void>;
  toggleCaptions: () => void;
  togglePictureInPicture: (videoEl?: HTMLVideoElement | null) => Promise<void>;
  clearError: () => void;
  sendChatMessage: (text: string) => void;
}

const CallContext = createContext<CallContextType | null>(null);

export const useCall = () => {
  const context = useContext(CallContext);
  if (!context) {
    throw new Error('useCall must be used within a CallProvider');
  }
  return context;
};

interface CallProviderProps {
  code: string;
  clientId: string;
  userName: string;
  ws: WebSocket | null;
  children: React.ReactNode;
}

// Plays one remote participant's audio track safely without echo
const RemoteAudioPlayer: React.FC<{ stream: MediaStream }> = ({ stream }) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    const el = audioRef.current;
    if (!el || !stream) return;
    if (el.srcObject !== stream) {
      el.srcObject = stream;
    }
    el.muted = false;
    el.volume = 1.0;
    const playPromise = el.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch((err) => {
        console.warn('Autoplay blocked until user interaction:', err);
        const resume = () => {
          el.play().catch(() => {});
          window.removeEventListener('click', resume);
          window.removeEventListener('touchstart', resume);
        };
        window.addEventListener('click', resume, { once: true });
        window.addEventListener('touchstart', resume, { once: true });
      });
    }
  }, [stream]);

  return <audio ref={audioRef} autoPlay playsInline className="hidden" />;
};

export const CallProvider: React.FC<CallProviderProps> = ({
  code,
  clientId,
  userName,
  ws,
  children,
}) => {
  // Call state
  const [callState, setCallState] = useState<CallState>('idle');
  const [callMode, setCallMode] = useState<CallMode>('video');
  const [viewMode, setViewMode] = useState<CallViewMode>('mini');
  const [callerName, setCallerName] = useState<string>('Friend');
  const [isMicMuted, setIsMicMuted] = useState<boolean>(false);
  const [isVideoOff, setIsVideoOff] = useState<boolean>(false);
  const [isLocalSpeaking, setIsLocalSpeaking] = useState<boolean>(false);
  const [isScreenSharing, setIsScreenSharing] = useState<boolean>(false);
  const [callDuration, setCallDuration] = useState<number>(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isPiPActive, setIsPiPActive] = useState<boolean>(false);

  // Streams (remote participants ONLY - self is never added to participants)
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [screenStream, setScreenStream] = useState<MediaStream | null>(null);
  const [participants, setParticipants] = useState<Participant[]>([]);
  const [activeSpeakerId, setActiveSpeakerId] = useState<string | null>(null);

  // Captions
  const [captionsEnabled, setCaptionsEnabled] = useState<boolean>(false);
  const [activeCaption, setActiveCaption] = useState<{ speaker: string; text: string } | null>(null);
  const recognitionRef = useRef<any>(null);

  // Refs to prevent stale closures inside WS / timers / unload handlers
  const wsRef = useRef<WebSocket | null>(ws);
  const callStateRef = useRef<CallState>(callState);
  const callModeRef = useRef<CallMode>(callMode);
  const isMicMutedRef = useRef<boolean>(isMicMuted);
  const isVideoOffRef = useRef<boolean>(isVideoOff);
  const participantsRef = useRef<Participant[]>(participants);
  const userNameRef = useRef<string>(userName);
  const clientIdRef = useRef<string>(clientId);

  const peerConnectionsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const remoteStreamsRef = useRef<Map<string, MediaStream>>(new Map());
  const iceCandidateQueueRef = useRef<Map<string, RTCIceCandidateInit[]>>(new Map());
  const localStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const canvasLoopRef = useRef<number | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const animFrameRef = useRef<number | null>(null);
  const incomingPeerIdRef = useRef<string | null>(null);

  useEffect(() => { wsRef.current = ws; }, [ws]);
  useEffect(() => { callStateRef.current = callState; }, [callState]);
  useEffect(() => { callModeRef.current = callMode; }, [callMode]);
  useEffect(() => { isMicMutedRef.current = isMicMuted; }, [isMicMuted]);
  useEffect(() => { isVideoOffRef.current = isVideoOff; }, [isVideoOff]);
  useEffect(() => { participantsRef.current = participants; }, [participants]);
  useEffect(() => { userNameRef.current = userName; }, [userName]);
  useEffect(() => { clientIdRef.current = clientId; }, [clientId]);

  const sendSignal = useCallback((payload: Record<string, any>) => {
    const socket = wsRef.current;
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({
        type: 'call_signal',
        fromName: userNameRef.current,
        ...payload,
      }));
      return true;
    }
    return false;
  }, []);

  // 1. Send Chat message via WS
  const sendChatMessage = useCallback((text: string) => {
    const socket = wsRef.current;
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({
        type: 'chat_message',
        text,
        senderName: userNameRef.current,
      }));
    }
  }, []);

  // 2. Call Timer
  useEffect(() => {
    if (callState === 'connected') {
      timerRef.current = setInterval(() => {
        setCallDuration((d) => d + 1);
      }, 1000);
    } else {
      if (timerRef.current) clearInterval(timerRef.current);
      if (callState === 'idle') setCallDuration(0);
    }
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [callState]);

  // 3. Audio Activity Detection (Speaking Indicator)
  const setupAudioMonitoring = useCallback((stream: MediaStream) => {
    try {
      if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
      if (audioContextRef.current) {
        audioContextRef.current.close().catch(() => {});
      }

      const audioTrack = stream.getAudioTracks()[0];
      if (!audioTrack) return;

      const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
      if (!AudioContextClass) return;
      const audioCtx = new AudioContextClass();
      audioContextRef.current = audioCtx;

      const source = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      analyserRef.current = analyser;

      const bufferLength = analyser.frequencyBinCount;
      const dataArray = new Uint8Array(bufferLength);

      const checkAudioLevel = () => {
        if (!analyserRef.current) return;
        analyserRef.current.getByteFrequencyData(dataArray);
        let sum = 0;
        for (let i = 0; i < bufferLength; i++) sum += dataArray[i];
        const avg = sum / bufferLength;
        const speaking = avg > 18 && !isMicMutedRef.current;

        setIsLocalSpeaking(speaking);
        if (speaking) {
          setActiveSpeakerId(clientIdRef.current);
        }

        animFrameRef.current = requestAnimationFrame(checkAudioLevel);
      };

      checkAudioLevel();
    } catch (e) {
      console.warn('Audio monitor not available:', e);
    }
  }, []);

  // 4. Clean canvas fallback (only if camera & mic completely unavailable)
  const createCanvasFallbackStream = useCallback((): MediaStream => {
    if (canvasLoopRef.current) cancelAnimationFrame(canvasLoopRef.current);
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 480;
    const ctx = canvas.getContext('2d');
    let frame = 0;

    const drawLoop = () => {
      if (!ctx) return;
      frame++;
      const grad = ctx.createLinearGradient(0, 0, 640, 480);
      grad.addColorStop(0, '#130c24');
      grad.addColorStop(1, '#2e1065');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 640, 480);

      const pulse = Math.sin(frame * 0.08) * 10;
      ctx.beginPath();
      ctx.arc(320, 210, 52 + pulse, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(168, 85, 247, 0.25)';
      ctx.fill();

      ctx.beginPath();
      ctx.arc(320, 210, 42, 0, Math.PI * 2);
      ctx.fillStyle = '#9333ea';
      ctx.fill();

      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 28px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(userNameRef.current.charAt(0).toUpperCase() || 'U', 320, 220);

      ctx.font = '15px sans-serif';
      ctx.fillStyle = '#e9d5ff';
      ctx.fillText(`${userNameRef.current} (Camera unavailable)`, 320, 300);

      canvasLoopRef.current = requestAnimationFrame(drawLoop);
    };
    drawLoop();

    return (canvas as any).captureStream ? (canvas as any).captureStream(15) : new MediaStream();
  }, []);

  // 5. Setup Local Media with Graceful Degradation (HD -> basic -> audio-only -> virtual)
  const setupLocalMedia = useCallback(async (withVideo: boolean): Promise<MediaStream> => {
    // Reuse existing live stream if it already satisfies requirements
    if (localStreamRef.current) {
      const hasLiveAudio = localStreamRef.current.getAudioTracks().some(t => t.readyState === 'live');
      const hasLiveVideo = localStreamRef.current.getVideoTracks().some(t => t.readyState === 'live');
      if (hasLiveAudio && (!withVideo || hasLiveVideo)) {
        return localStreamRef.current;
      }
    }

    const audioConstraints: MediaTrackConstraints = {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    };

    try {
      let stream: MediaStream;
      if (withVideo) {
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: {
              width: { ideal: 1280, min: 320 },
              height: { ideal: 720, min: 240 },
              facingMode: 'user',
              frameRate: { ideal: 30 },
            },
            audio: audioConstraints,
          });
        } catch {
          try {
            stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
          } catch {
            // Camera failed or missing — fall back to audio-only so user can still talk!
            stream = await navigator.mediaDevices.getUserMedia({ video: false, audio: audioConstraints });
            setIsVideoOff(true);
            showToast('info', 'Camera unavailable — joined with audio only');
          }
        }
      } else {
        stream = await navigator.mediaDevices.getUserMedia({ video: false, audio: audioConstraints });
      }

      stream.getAudioTracks().forEach(t => { t.enabled = !isMicMutedRef.current; });
      stream.getVideoTracks().forEach(t => { t.enabled = !isVideoOffRef.current; });

      // Stop old tracks if replacing
      if (localStreamRef.current && localStreamRef.current !== stream) {
        localStreamRef.current.getTracks().forEach(t => t.stop());
      }

      localStreamRef.current = stream;
      setLocalStream(stream);
      setErrorMessage(null);
      setupAudioMonitoring(stream);
      return stream;
    } catch (err: any) {
      console.warn('Media devices error:', err);
      const msg =
        err?.name === 'NotAllowedError'
          ? 'Microphone/camera permission denied. Please allow access in your browser bar.'
          : err?.name === 'NotFoundError'
          ? 'No microphone or camera found on this device.'
          : 'Could not access microphone/camera. Check browser permissions.';
      setErrorMessage(msg);
      showToast('error', msg, 5000);

      const fallback = withVideo ? createCanvasFallbackStream() : new MediaStream();
      localStreamRef.current = fallback;
      setLocalStream(fallback);
      return fallback;
    }
  }, [createCanvasFallbackStream, setupAudioMonitoring]);

  // Helper to attach local tracks without duplicating senders
  const syncLocalTracksToPC = useCallback((pc: RTCPeerConnection) => {
    const stream = localStreamRef.current;
    if (!stream) return;

    const senders = pc.getSenders();
    stream.getTracks().forEach((track) => {
      const sameKindSender = senders.find((s) => s.track && s.track.kind === track.kind);
      if (sameKindSender) {
        if (sameKindSender.track !== track) {
          sameKindSender.replaceTrack(track).catch(() => {});
        }
      } else {
        pc.addTrack(track, stream);
      }
    });
  }, []);

  // 6. End Call Action (releases all cameras & mics cleanly)
  const endCall = useCallback((notifyPeer = true) => {
    if (timerRef.current) clearInterval(timerRef.current);
    if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
    if (canvasLoopRef.current) cancelAnimationFrame(canvasLoopRef.current);
    canvasLoopRef.current = null;

    if (audioContextRef.current) {
      audioContextRef.current.close().catch(() => {});
      audioContextRef.current = null;
      analyserRef.current = null;
    }

    if (recognitionRef.current) {
      try { recognitionRef.current.stop(); } catch {}
      recognitionRef.current = null;
    }

    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((t) => t.stop());
      localStreamRef.current = null;
    }
    if (screenStreamRef.current) {
      screenStreamRef.current.getTracks().forEach((t) => t.stop());
      screenStreamRef.current = null;
      setScreenStream(null);
      setIsScreenSharing(false);
    }

    setLocalStream(null);
    setParticipants([]);
    setIsLocalSpeaking(false);
    setActiveSpeakerId(null);

    peerConnectionsRef.current.forEach((pc) => {
      try { pc.close(); } catch {}
    });
    peerConnectionsRef.current.clear();
    remoteStreamsRef.current.clear();
    iceCandidateQueueRef.current.clear();

    if (notifyPeer && callStateRef.current !== 'idle') {
      sendSignal({ signalType: 'call_end' });
    }

    incomingPeerIdRef.current = null;
    setCallState('idle');
    setViewMode('mini');
    setCallDuration(0);
    setIsMicMuted(false);
    setIsVideoOff(false);
    setIsPiPActive(false);
  }, [sendSignal]);

  // 7. Create or Get Peer Connection
  const getOrCreatePeerConnection = useCallback(
    (peerId: string, peerName = 'Friend', peerColor = '#7621B0') => {
      let pc = peerConnectionsRef.current.get(peerId);
      if (pc && pc.signalingState !== 'closed') {
        syncLocalTracksToPC(pc);
        return pc;
      }

      pc = new RTCPeerConnection(getIceServers());
      peerConnectionsRef.current.set(peerId, pc);

      // Ensure remote participant entry exists immediately (even before media arrives)
      setParticipants((prev) => {
        if (peerId === clientIdRef.current) return prev;
        if (prev.some((p) => p.id === peerId)) return prev;
        return [
          ...prev,
          {
            id: peerId,
            name: peerName,
            color: peerColor,
            isMuted: false,
            isVideoOff: callModeRef.current === 'audio',
            isSpeaking: false,
            stream: null,
          },
        ];
      });

      syncLocalTracksToPC(pc);

      // ICE Candidate handler
      pc.onicecandidate = (event) => {
        if (event.candidate) {
          sendSignal({
            signalType: 'candidate',
            targetId: peerId,
            from: clientIdRef.current,
            data: event.candidate,
          });
        }
      };

      // Track arrival handler — combines audio + video tracks cleanly onto one stream per peer
      pc.ontrack = (event) => {
        let peerStream = remoteStreamsRef.current.get(peerId);
        if (event.streams && event.streams[0]) {
          peerStream = event.streams[0];
        } else {
          if (!peerStream) {
            peerStream = new MediaStream();
          }
          if (!peerStream.getTracks().some((t) => t.id === event.track.id)) {
            peerStream.addTrack(event.track);
          }
        }
        remoteStreamsRef.current.set(peerId, peerStream);

        const hasLiveVideo = peerStream.getVideoTracks().some((t) => t.enabled && t.readyState === 'live');
        // Clone reference slightly when track changes so React <audio>/<video> rebinds if needed
        const streamForState = peerStream;

        setParticipants((prev) => {
          if (peerId === clientIdRef.current) return prev;
          const existing = prev.find((p) => p.id === peerId);
          if (existing) {
            return prev.map((p) =>
              p.id === peerId
                ? { ...p, name: peerName || p.name, stream: streamForState, isVideoOff: !hasLiveVideo ? p.isVideoOff : false }
                : p
            );
          }
          return [
            ...prev,
            {
              id: peerId,
              name: peerName,
              color: peerColor,
              isMuted: false,
              isVideoOff: !hasLiveVideo,
              isSpeaking: false,
              stream: streamForState,
            },
          ];
        });
      };

      pc.onconnectionstatechange = () => {
        const state = pc?.connectionState;
        if (state === 'connected') {
          setCallState('connected');
        } else if (state === 'disconnected') {
          setCallState('reconnecting');
        } else if (state === 'failed') {
          setCallState('reconnecting');
          try {
            pc?.restartIce();
          } catch {}
        }
      };

      return pc;
    },
    [sendSignal, syncLocalTracksToPC]
  );

  const drainIceQueue = async (peerId: string, pc: RTCPeerConnection) => {
    const queue = iceCandidateQueueRef.current.get(peerId) || [];
    iceCandidateQueueRef.current.set(peerId, []);
    for (const cand of queue) {
      try {
        await pc.addIceCandidate(new RTCIceCandidate(cand));
      } catch (e) {
        console.warn('Queued ICE add notice:', e);
      }
    }
  };

  // 8. Upgrade current call to video cleanly (adds camera track + renegotiates)
  const upgradeToVideo = useCallback(async () => {
    setCallMode('video');
    setIsVideoOff(false);
    setViewMode('mini');

    try {
      const camStream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 1280, min: 320 },
          height: { ideal: 720, min: 240 },
          facingMode: 'user',
        },
        audio: false,
      });
      const camTrack = camStream.getVideoTracks()[0];
      if (!camTrack) return;

      if (!localStreamRef.current) {
        localStreamRef.current = new MediaStream([camTrack]);
      } else {
        // Remove any old ended video tracks
        localStreamRef.current.getVideoTracks().forEach((t) => {
          localStreamRef.current?.removeTrack(t);
          t.stop();
        });
        localStreamRef.current.addTrack(camTrack);
      }
      setLocalStream(new MediaStream(localStreamRef.current.getTracks()));

      // Renegotiate with all connected peers
      for (const [peerId, pc] of peerConnectionsRef.current.entries()) {
        syncLocalTracksToPC(pc);
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        sendSignal({
          signalType: 'offer',
          targetId: peerId,
          callMode: 'video',
          data: offer,
        });
      }

      sendSignal({ signalType: 'switch_video', callMode: 'video' });
      showToast('info', 'Switched to video call');
    } catch (err) {
      showToast('error', 'Could not enable camera');
    }
  }, [sendSignal, syncLocalTracksToPC]);

  // 9. Accept Call Action
  const acceptCall = useCallback(async (targetMode?: CallMode, targetPeerId?: string) => {
    const mode = targetMode || callModeRef.current;
    const peerId = targetPeerId || incomingPeerIdRef.current;
    setCallMode(mode);
    setCallState('connected');
    setViewMode('mini');
    setIsVideoOff(mode === 'audio');

    await setupLocalMedia(mode === 'video');

    sendSignal({
      signalType: 'call_accept',
      targetId: peerId || undefined,
      callMode: mode,
    });
    showToast('success', `${mode === 'video' ? 'Video' : 'Voice'} call connected`);
  }, [sendSignal, setupLocalMedia]);

  // 10. Start Call Action
  const startCall = useCallback(async (mode: CallMode) => {
    // If already in an audio call and user clicks Video, upgrade smoothly instead of restarting!
    if ((callStateRef.current === 'connected' || callStateRef.current === 'calling') && callModeRef.current === 'audio' && mode === 'video') {
      await upgradeToVideo();
      return;
    }

    // If there is a pending incoming call, clicking Meet/Voice accepts it directly
    if (callStateRef.current === 'incoming') {
      await acceptCall(mode);
      return;
    }

    setCallMode(mode);
    setCallState('calling');
    setViewMode('mini');
    setIsVideoOff(mode === 'audio');

    await setupLocalMedia(mode === 'video');

    const sent = sendSignal({
      signalType: 'call_request',
      callMode: mode,
      fromColor: '#B600A8',
    });
    if (!sent) {
      showToast('error', 'Not connected to room yet. Retrying...');
    } else {
      showToast('info', mode === 'video' ? 'Starting video call...' : 'Calling room...');
    }
  }, [acceptCall, sendSignal, setupLocalMedia, upgradeToVideo]);

  // 11. Decline Call Action
  const declineCall = useCallback(() => {
    sendSignal({
      signalType: 'call_reject',
      targetId: incomingPeerIdRef.current || undefined,
    });
    incomingPeerIdRef.current = null;
    setCallState('idle');
  }, [sendSignal]);

  // 12. Handle Incoming WebRTC Signaling (stable listener reading refs)
  useEffect(() => {
    if (!ws) return;

    const handleMessage = async (e: MessageEvent) => {
      try {
        const msg = JSON.parse(e.data);

        // A. Speech Captions
        if (msg.type === 'caption_message') {
          setActiveCaption({
            speaker: msg.fromName || 'Friend',
            text: msg.text,
          });
          setTimeout(() => setActiveCaption(null), 4500);
          return;
        }

        // B. Call Signaling
        if (msg.type !== 'call_signal') return;
        const { signalType, from, fromName, fromColor, targetId, callMode: incomingMode, data } = msg;

        // Ignore own signals or signals meant for someone else
        if (!from || from === clientIdRef.current) return;
        if (targetId && targetId !== clientIdRef.current) return;

        // 1. Incoming Call Request
        if (signalType === 'call_request') {
          const mode: CallMode = incomingMode === 'audio' ? 'audio' : 'video';
          incomingPeerIdRef.current = from;
          setCallerName(fromName || 'Friend');

          if (callStateRef.current === 'calling') {
            // Simultaneous click tie-breaker: smaller clientId accepts
            if (clientIdRef.current < from) {
              await acceptCall(mode, from);
            }
            return;
          }

          if (callStateRef.current === 'connected') {
            // Already connected (e.g. peer re-joined) -> answer offer flow by accepting
            sendSignal({
              signalType: 'call_accept',
              targetId: from,
              callMode: callModeRef.current,
            });
            return;
          }

          setCallMode(mode);
          setCallState('incoming');
          showToast('info', `Incoming ${mode} call from ${fromName || 'Friend'}`);
        }

        // 2. Call Accepted (Caller creates SDP Offer)
        else if (signalType === 'call_accept') {
          setCallState('connected');
          const mode: CallMode = incomingMode === 'audio' ? 'audio' : callModeRef.current;
          setCallMode(mode);

          if (!localStreamRef.current) {
            await setupLocalMedia(mode === 'video');
          }

          const pc = getOrCreatePeerConnection(from, fromName, fromColor);
          syncLocalTracksToPC(pc);

          // Ensure transceivers exist even if one side has no mic/cam
          if (pc.getTransceivers().length === 0) {
            pc.addTransceiver('audio', { direction: 'sendrecv' });
            if (mode === 'video') {
              pc.addTransceiver('video', { direction: 'sendrecv' });
            }
          }

          const offer = await pc.createOffer({
            offerToReceiveAudio: true,
            offerToReceiveVideo: mode === 'video',
          });
          await pc.setLocalDescription(offer);

          sendSignal({
            signalType: 'offer',
            targetId: from,
            callMode: mode,
            data: offer,
          });
          showToast('success', `${fromName || 'Friend'} joined the call`);
        }

        // 3. Incoming Offer
        else if (signalType === 'offer') {
          const mode: CallMode = incomingMode === 'audio' ? 'audio' : 'video';
          setCallState('connected');
          setCallMode(mode);

          if (!localStreamRef.current) {
            await setupLocalMedia(mode === 'video');
          }

          const pc = getOrCreatePeerConnection(from, fromName, fromColor);

          // Handle glare cleanly
          if (pc.signalingState !== 'stable') {
            try {
              await Promise.all([
                pc.setLocalDescription({ type: 'rollback' }),
                pc.setRemoteDescription(new RTCSessionDescription(data)),
              ]);
            } catch {
              await pc.setRemoteDescription(new RTCSessionDescription(data));
            }
          } else {
            await pc.setRemoteDescription(new RTCSessionDescription(data));
          }

          syncLocalTracksToPC(pc);
          await drainIceQueue(from, pc);

          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);

          sendSignal({
            signalType: 'answer',
            targetId: from,
            callMode: mode,
            data: answer,
          });
        }

        // 4. Incoming Answer
        else if (signalType === 'answer') {
          const pc = peerConnectionsRef.current.get(from);
          if (pc && pc.signalingState === 'have-local-offer') {
            await pc.setRemoteDescription(new RTCSessionDescription(data));
            await drainIceQueue(from, pc);
          }
        }

        // 5. Incoming ICE Candidate
        else if (signalType === 'candidate') {
          const pc = peerConnectionsRef.current.get(from);
          if (pc && pc.remoteDescription && pc.remoteDescription.type) {
            try {
              await pc.addIceCandidate(new RTCIceCandidate(data));
            } catch (iceErr) {
              console.warn('ICE candidate add error:', iceErr);
            }
          } else {
            const queue = iceCandidateQueueRef.current.get(from) || [];
            queue.push(data);
            iceCandidateQueueRef.current.set(from, queue);
          }
        }

        // 6. Media state updates from peer
        else if (signalType === 'media_state') {
          setParticipants((prev) =>
            prev.map((p) =>
              p.id === from
                ? {
                    ...p,
                    isMuted: data?.isMuted !== undefined ? !!data.isMuted : p.isMuted,
                    isVideoOff: data?.isVideoOff !== undefined ? !!data.isVideoOff : p.isVideoOff,
                  }
                : p
            )
          );
        }

        // 7. Switch to Video Call
        else if (signalType === 'switch_video') {
          setCallMode('video');
          setParticipants((prev) =>
            prev.map((p) => (p.id === from ? { ...p, isVideoOff: false } : p))
          );
          showToast('info', `${fromName || 'Friend'} turned on video`);
        }

        // 8. End / Reject / Leave Call (never ping-pong call_end back!)
        else if (signalType === 'call_end' || signalType === 'call_reject' || signalType === 'meet_leave') {
          const pc = peerConnectionsRef.current.get(from);
          if (pc) {
            try { pc.close(); } catch {}
            peerConnectionsRef.current.delete(from);
          }
          remoteStreamsRef.current.delete(from);

          const remaining = participantsRef.current.filter((p) => p.id !== from);
          setParticipants(remaining);

          if (signalType === 'call_reject' && callStateRef.current === 'calling') {
            showToast('info', `${fromName || 'Friend'} declined the call`);
            endCall(false);
          } else if (remaining.length === 0 && (callStateRef.current === 'connected' || callStateRef.current === 'reconnecting')) {
            showToast('info', 'Call ended');
            endCall(false);
          } else if (signalType === 'call_end' && callStateRef.current === 'incoming' && incomingPeerIdRef.current === from) {
            endCall(false);
          }
        }
      } catch (err) {
        console.error('Call signaling error:', err);
      }
    };

    ws.addEventListener('message', handleMessage);
    return () => {
      ws.removeEventListener('message', handleMessage);
    };
  }, [ws, acceptCall, endCall, getOrCreatePeerConnection, sendSignal, setupLocalMedia, syncLocalTracksToPC]);

  // 13. Toggle Microphone Mute (syncs state to peers)
  const toggleMic = useCallback(() => {
    const next = !isMicMutedRef.current;
    setIsMicMuted(next);
    if (localStreamRef.current) {
      localStreamRef.current.getAudioTracks().forEach((t) => (t.enabled = !next));
    }
    sendSignal({
      signalType: 'media_state',
      data: { isMuted: next, isVideoOff: isVideoOffRef.current },
    });
  }, [sendSignal]);

  // 14. Toggle Camera On/Off (syncs state to peers)
  const toggleCamera = useCallback(async () => {
    const next = !isVideoOffRef.current;
    // If turning ON camera when stream had no video track yet, request camera!
    if (!next && localStreamRef.current && localStreamRef.current.getVideoTracks().length === 0) {
      await upgradeToVideo();
      return;
    }
    setIsVideoOff(next);
    if (localStreamRef.current) {
      localStreamRef.current.getVideoTracks().forEach((t) => (t.enabled = !next));
    }
    sendSignal({
      signalType: 'media_state',
      data: { isMuted: isMicMutedRef.current, isVideoOff: next },
    });
  }, [sendSignal, upgradeToVideo]);

  // 15. Toggle Screen Share
  const toggleScreenShare = useCallback(async () => {
    if (isScreenSharing) {
      if (screenStreamRef.current) {
        screenStreamRef.current.getTracks().forEach((t) => t.stop());
        screenStreamRef.current = null;
        setScreenStream(null);
      }
      setIsScreenSharing(false);

      if (localStreamRef.current) {
        const vTrack = localStreamRef.current.getVideoTracks()[0];
        if (vTrack) {
          peerConnectionsRef.current.forEach((pc) => {
            const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
            if (sender) sender.replaceTrack(vTrack).catch(() => {});
          });
        }
      }
    } else {
      try {
        const sStream = await navigator.mediaDevices.getDisplayMedia({
          video: true,
          audio: true,
        });
        screenStreamRef.current = sStream;
        setScreenStream(sStream);
        setIsScreenSharing(true);

        const screenTrack = sStream.getVideoTracks()[0];
        peerConnectionsRef.current.forEach((pc) => {
          const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
          if (sender && screenTrack) {
            sender.replaceTrack(screenTrack).catch(() => {});
          }
        });

        screenTrack.onended = () => {
          setIsScreenSharing(false);
          screenStreamRef.current = null;
          setScreenStream(null);
          if (localStreamRef.current) {
            const vTrack = localStreamRef.current.getVideoTracks()[0];
            if (vTrack) {
              peerConnectionsRef.current.forEach((pc) => {
                const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
                if (sender) sender.replaceTrack(vTrack).catch(() => {});
              });
            }
          }
        };
      } catch (e) {
        console.warn('Screen share canceled:', e);
      }
    }
  }, [isScreenSharing]);

  // 16. Toggle Live Captions
  const toggleCaptions = useCallback(() => {
    const next = !captionsEnabled;
    setCaptionsEnabled(next);

    const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;

    if (next && SpeechRecognition) {
      try {
        const rec = new SpeechRecognition();
        rec.continuous = true;
        rec.interimResults = true;
        rec.lang = 'en-US';

        rec.onresult = (event: any) => {
          const current = event.resultIndex;
          const transcript = event.results[current][0].transcript;
          setActiveCaption({
            speaker: `${userNameRef.current} (You)`,
            text: transcript,
          });

          const socket = wsRef.current;
          if (socket && socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({
              type: 'caption_message',
              fromName: userNameRef.current,
              text: transcript,
            }));
          }
        };

        rec.start();
        recognitionRef.current = rec;
      } catch (err) {
        console.warn('Speech recognition error:', err);
      }
    } else {
      if (recognitionRef.current) {
        try { recognitionRef.current.stop(); } catch {}
        recognitionRef.current = null;
      }
      setActiveCaption(null);
    }
  }, [captionsEnabled]);

  // 17. Picture-in-Picture API
  const togglePictureInPicture = useCallback(async (videoEl?: HTMLVideoElement | null) => {
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
        setIsPiPActive(false);
      } else if (videoEl && document.pictureInPictureEnabled) {
        await videoEl.requestPictureInPicture();
        setIsPiPActive(true);
        videoEl.addEventListener('leavepictureinpicture', () => {
          setIsPiPActive(false);
        }, { once: true });
      }
    } catch (e) {
      console.warn('Picture-in-picture failed:', e);
    }
  }, []);

  // Clean teardown on window unload
  useEffect(() => {
    const handleUnload = () => {
      endCall(true);
    };
    window.addEventListener('beforeunload', handleUnload);
    return () => window.removeEventListener('beforeunload', handleUnload);
  }, [endCall]);

  // Clean teardown when switching to a different room code
  const prevCodeRef = useRef(code);
  useEffect(() => {
    if (prevCodeRef.current !== code) {
      prevCodeRef.current = code;
      if (callStateRef.current !== 'idle') {
        endCall(true);
      }
    }
  }, [code, endCall]);

  return (
    <CallContext.Provider
      value={{
        code,
        clientId,
        userName,
        callState,
        callMode,
        viewMode,
        callerName,
        isMicMuted,
        isVideoOff,
        isLocalSpeaking,
        isScreenSharing,
        callDuration,
        localStream,
        screenStream,
        participants,
        activeSpeakerId,
        captionsEnabled,
        activeCaption,
        errorMessage,
        isPiPActive,
        setViewMode,
        startCall,
        acceptCall,
        declineCall,
        endCall,
        toggleMic,
        toggleCamera,
        toggleScreenShare,
        toggleCaptions,
        togglePictureInPicture,
        clearError: () => setErrorMessage(null),
        sendChatMessage,
      }}
    >
      {children}
      {/* Single dedicated Remote Audio playback per remote peer (never self!) */}
      {participants
        .filter((p) => p.id !== clientId && p.stream)
        .map((p) => (
          <RemoteAudioPlayer key={`remote-audio-${p.id}`} stream={p.stream!} />
        ))}
    </CallContext.Provider>
  );
};
