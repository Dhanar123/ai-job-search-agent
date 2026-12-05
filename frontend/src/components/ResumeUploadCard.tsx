import React, { useRef, useState } from 'react';
import { ArrowUp, CheckCircle2, FileText, Loader2 } from 'lucide-react';

interface ResumeUploadCardProps {
  filename: string | null;
  textLength: number | null;
  isUploading: boolean;
  error: string | null;
  onUploadFile: (file: File) => void;
}

export const ResumeUploadCard: React.FC<ResumeUploadCardProps> = ({
  filename,
  textLength,
  isUploading,
  error,
  onUploadFile,
}) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);

  const handleFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const file = files[0];
    onUploadFile(file);
  };

  return (
    <div>
      <div
        role="button"
        tabIndex={0}
        aria-label={filename ? 'Replace resume PDF' : 'Upload resume PDF'}
        className={`resume-drop-pill ${isDragging ? 'is-dragging' : ''} ${
          filename ? 'has-file' : ''
        }`}
        onClick={() => {
          if (!isUploading) inputRef.current?.click();
        }}
        onKeyDown={(e) => {
          if ((e.key === 'Enter' || e.key === ' ') && !isUploading) {
            e.preventDefault();
            inputRef.current?.click();
          }
        }}
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragging(false);
          if (!isUploading) handleFiles(e.dataTransfer.files);
        }}
      >
        <input
          ref={inputRef}
          type="file"
          accept=".pdf,application/pdf"
          style={{ display: 'none' }}
          onChange={(e) => {
            handleFiles(e.target.files);
            e.target.value = '';
          }}
        />

        <span className="resume-pill-icon">
          {isUploading ? (
            <Loader2 size={18} className="spin" />
          ) : filename ? (
            <CheckCircle2 size={18} />
          ) : (
            <ArrowUp size={18} />
          )}
        </span>

        <p className="resume-pill-title">
          {isUploading
            ? 'Parsing resume with AI...'
            : filename
              ? 'Replace resume'
              : 'Upload resume'}
        </p>

        <p className="resume-pill-sub" title={filename || undefined}>
          {filename ? (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <FileText size={12} />
              {filename}
              {textLength ? ` (${textLength.toLocaleString()} chars)` : ''}
            </span>
          ) : (
            'Drag & drop PDF or click to browse'
          )}
        </p>
      </div>

      {error && (
        <div className="alert-banner error" style={{ marginTop: 10 }}>
          <span>{error}</span>
        </div>
      )}
    </div>
  );
};
