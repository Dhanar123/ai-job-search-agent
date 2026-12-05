import React, { useRef, useState } from 'react';
import { X } from 'lucide-react';

interface TagInputProps {
  id?: string;
  label: string;
  hint?: string;
  tags: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
  presets?: string[];
  hideSelectedPresets?: boolean;
  variant?: 'default' | 'excluded';
}

export const TagInput: React.FC<TagInputProps> = ({
  id,
  label,
  hint,
  tags,
  onChange,
  placeholder = 'Type & press Enter...',
  presets = [],
  hideSelectedPresets = false,
  variant = 'default',
}) => {
  const [draft, setDraft] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  const commitDraft = (raw: string) => {
    const parts = raw
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.length === 0) return;

    const existingLower = new Set(tags.map((t) => t.toLowerCase()));
    const additions: string[] = [];
    for (const part of parts) {
      if (!existingLower.has(part.toLowerCase())) {
        existingLower.add(part.toLowerCase());
        additions.push(part);
      }
    }
    if (additions.length > 0) {
      onChange([...tags, ...additions]);
    }
    setDraft('');
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      commitDraft(draft);
    } else if (e.key === 'Backspace' && draft === '' && tags.length > 0) {
      onChange(tags.slice(0, -1));
    }
  };

  const removeTag = (index: number) => {
    onChange(tags.filter((_, idx) => idx !== index));
  };

  const togglePreset = (preset: string) => {
    const exists = tags.some((t) => t.toLowerCase() === preset.toLowerCase());
    if (exists) {
      onChange(tags.filter((t) => t.toLowerCase() !== preset.toLowerCase()));
    } else {
      onChange([...tags, preset]);
    }
  };

  const visiblePresets = hideSelectedPresets
    ? presets.filter((p) => !tags.some((t) => t.toLowerCase() === p.toLowerCase()))
    : presets;

  return (
    <div className="field-group">
      <div className="field-label-row">
        <label className="field-label" htmlFor={id}>
          {label}
        </label>
        {hint && <span className="field-hint">{hint}</span>}
      </div>

      <div
        className="tag-input-box"
        onClick={() => inputRef.current?.focus()}
      >
        {tags.map((tag, idx) => (
          <span
            key={`${tag}-${idx}`}
            className={`tag-item ${variant === 'excluded' ? 'excluded' : ''}`}
          >
            {tag}
            <button
              type="button"
              className="tag-remove-btn"
              aria-label={`Remove ${tag}`}
              onClick={(e) => {
                e.stopPropagation();
                removeTag(idx);
              }}
            >
              <X size={12} />
            </button>
          </span>
        ))}
        <input
          ref={inputRef}
          id={id}
          type="text"
          className="tag-inline-input"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={handleKeyDown}
          onBlur={() => {
            if (draft.trim()) commitDraft(draft);
          }}
          placeholder={tags.length === 0 ? placeholder : 'Add more...'}
        />
      </div>

      {visiblePresets.length > 0 && (
        <div className="quick-presets">
          {visiblePresets.map((preset) => {
            const active = tags.some((t) => t.toLowerCase() === preset.toLowerCase());
            return (
              <button
                key={preset}
                type="button"
                className={`preset-pill ${active ? 'active' : ''}`}
                onClick={() => togglePreset(preset)}
              >
                {active ? `✓ ${preset}` : `+ ${preset}`}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
