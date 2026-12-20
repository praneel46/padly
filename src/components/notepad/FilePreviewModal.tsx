import React, { useEffect, useState } from 'react';
import {
  X, Download, Trash2, ExternalLink, FileText, Music, Image as ImageIcon,
  File, Video
} from 'lucide-react';
import { PadFile } from './FilesPanel';
import { getApiUrl } from '../../lib/api';

interface FilePreviewModalProps {
  file: PadFile | null;
  onClose: () => void;
  onDelete?: (fileId: string) => void;
}

const isTextLike = (file: PadFile): boolean => {
  const mime = (file.mime_type || '').toLowerCase();
  const name = (file.filename || '').toLowerCase();
  if (mime.startsWith('text/')) return true;
  if (['application/json', 'application/xml', 'application/javascript'].includes(mime)) return true;
  return /\.(txt|md|markdown|json|csv|xml|log|js|ts|tsx|jsx|py|java|c|cpp|h|css|html|yml|yaml|sql|sh)$/.test(name);
};

export const FilePreviewModal: React.FC<FilePreviewModalProps> = ({
  file,
  onClose,
  onDelete,
}) => {
  const [textContent, setTextContent] = useState<string | null>(null);
  const [loadingText, setLoadingText] = useState(false);

  useEffect(() => {
    if (!file) {
      setTextContent(null);
      return;
    }

    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleEsc);

    if (isTextLike(file)) {
      setLoadingText(true);
      setTextContent(null);
      fetch(getApiUrl(file.url))
        .then(r => (r.ok ? r.text() : Promise.reject(new Error('Failed to load'))))
        .then(txt => setTextContent(txt))
        .catch(() => setTextContent('Unable to load text preview. Please download the file to view it.'))
        .finally(() => setLoadingText(false));
    } else {
      setTextContent(null);
      setLoadingText(false);
    }

    return () => window.removeEventListener('keydown', handleEsc);
  }, [file, onClose]);

  if (!file) return null;

  const fullUrl = getApiUrl(file.url);
  const mime = (file.mime_type || '').toLowerCase();
  const name = (file.filename || '').toLowerCase();
  const isImage = mime.startsWith('image/') || /\.(png|jpe?g|gif|webp|svg|bmp|ico)$/.test(name);
  const isPdf = mime.includes('pdf') || name.endsWith('.pdf');
  const isAudio = mime.startsWith('audio/') || /\.(mp3|wav|ogg|m4a|aac|flac)$/.test(name);
  const isVideo = mime.startsWith('video/') || /\.(mp4|webm|mov|mkv|avi)$/.test(name);
  const isText = !isPdf && !isImage && !isAudio && !isVideo && isTextLike(file);

  const HeaderIcon = isImage
    ? ImageIcon
    : isAudio
    ? Music
    : isVideo
    ? Video
    : isPdf || isText
    ? FileText
    : File;

  return (
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center p-2 sm:p-5 bg-black/85 backdrop-blur-md"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="bg-[#121118] border border-purple-500/30 rounded-2xl sm:rounded-3xl w-[96vw] max-w-6xl h-[92vh] flex flex-col shadow-[0_0_60px_rgba(0,0,0,0.85)] overflow-hidden"
      >
        {/* Top Action Bar */}
        <div className="flex items-center justify-between gap-3 px-4 sm:px-6 py-3.5 bg-[#171521] border-b border-[#262626] shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-purple-600/20 border border-purple-500/30 text-purple-300 flex items-center justify-center shrink-0">
              <HeaderIcon className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h4 className="text-sm sm:text-base font-semibold text-white truncate">
                {file.filename}
              </h4>
              <p className="text-[11px] text-[#8a919e]">
                {(file.size / 1024).toFixed(1)} KB • {file.mime_type || 'file'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <a
              href={fullUrl}
              target="_blank"
              rel="noreferrer"
              className="p-2 rounded-xl bg-white/5 hover:bg-white/10 text-[#D7E2EA] hover:text-white border border-white/10 transition flex items-center gap-1.5 text-xs"
              title="Open in new tab"
            >
              <ExternalLink className="w-4 h-4" />
              <span className="hidden md:inline">Open</span>
            </a>

            <a
              href={fullUrl}
              download={file.filename}
              target="_blank"
              rel="noreferrer"
              className="p-2 rounded-xl bg-purple-600/20 hover:bg-purple-600/40 text-purple-200 hover:text-white border border-purple-500/30 transition flex items-center gap-1.5 text-xs"
              title="Download file"
            >
              <Download className="w-4 h-4" />
              <span className="hidden md:inline">Download</span>
            </a>

            {onDelete && (
              <button
                onClick={() => {
                  onDelete(file.id);
                  onClose();
                }}
                className="p-2 rounded-xl bg-rose-600/15 hover:bg-rose-600/35 text-rose-300 hover:text-white border border-rose-500/30 transition flex items-center gap-1.5 text-xs cursor-pointer"
                title="Delete file"
              >
                <Trash2 className="w-4 h-4" />
                <span className="hidden md:inline">Delete</span>
              </button>
            )}

            <button
              onClick={onClose}
              className="p-2 rounded-xl bg-white/5 hover:bg-white/15 text-[#9ca3af] hover:text-white transition cursor-pointer ml-1"
              title="Close preview (Esc)"
              aria-label="Close preview"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Large Content Viewport */}
        <div className="flex-1 min-h-0 w-full bg-[#09090d] flex items-center justify-center p-2 sm:p-4 overflow-auto">
          {isImage ? (
            <img
              src={fullUrl}
              alt={file.filename}
              className="max-w-full max-h-full w-auto h-auto object-contain rounded-xl shadow-2xl"
            />
          ) : isPdf ? (
            <iframe
              src={fullUrl}
              title={file.filename}
              className="w-full h-full rounded-xl border border-[#262626] bg-white"
            />
          ) : isAudio ? (
            <div className="w-full max-w-xl bg-[#141220] border border-purple-500/30 rounded-3xl p-8 flex flex-col items-center gap-6 shadow-2xl text-center">
              <div className="w-24 h-24 rounded-3xl bg-gradient-to-tr from-blue-600/30 to-purple-600/30 border border-blue-400/30 flex items-center justify-center text-blue-300 shadow-lg">
                <Music className="w-11 h-11" />
              </div>
              <div className="w-full">
                <h5 className="text-base font-bold text-white break-words">{file.filename}</h5>
                <p className="text-xs text-[#8a919e] mt-1">{(file.size / 1024).toFixed(1)} KB</p>
              </div>
              <audio controls autoPlay src={fullUrl} className="w-full" />
            </div>
          ) : isVideo ? (
            <video
              controls
              autoPlay
              src={fullUrl}
              className="w-full h-full max-h-full object-contain rounded-xl bg-black"
            />
          ) : isText ? (
            <div className="w-full h-full overflow-auto rounded-xl bg-[#0e0d14] border border-[#262626] p-5 text-left">
              {loadingText ? (
                <p className="text-xs text-[#8a919e]">Loading document preview...</p>
              ) : (
                <pre className="text-xs sm:text-sm text-[#D7E2EA] font-mono whitespace-pre-wrap break-words leading-relaxed">
                  {textContent}
                </pre>
              )}
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center text-center gap-4 p-8 bg-[#141220] border border-[#262626] rounded-3xl max-w-md w-full">
              <div className="w-16 h-16 rounded-2xl bg-purple-900/30 border border-purple-500/30 flex items-center justify-center text-purple-300">
                <File className="w-8 h-8" />
              </div>
              <div>
                <p className="text-sm font-semibold text-white">{file.filename}</p>
                <p className="text-xs text-[#8a919e] mt-1">
                  Inline preview isn't supported for this file format. Download or open it in a new tab to view.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <a
                  href={fullUrl}
                  download={file.filename}
                  target="_blank"
                  rel="noreferrer"
                  className="glow-btn px-5 py-2.5 rounded-xl text-white text-xs font-semibold uppercase tracking-wider flex items-center gap-2"
                >
                  <Download className="w-4 h-4" /> Download
                </a>
                <a
                  href={fullUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-semibold uppercase tracking-wider flex items-center gap-2 transition"
                >
                  <ExternalLink className="w-4 h-4" /> Open
                </a>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
