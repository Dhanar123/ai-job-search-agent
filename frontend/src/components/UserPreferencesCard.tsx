import React from 'react';
import { Loader2, Minus, Plus, Search, SlidersHorizontal, Square } from 'lucide-react';
import type { SearchPreferencesRequest, SearchStreamEvent } from '../types';
import { TagInput } from './TagInput';

interface UserPreferencesCardProps {
  prefs: SearchPreferencesRequest;
  isSearching: boolean;
  streamState: SearchStreamEvent | null;
  onChange: (updater: (prev: SearchPreferencesRequest) => SearchPreferencesRequest) => void;
  onStartSearch: () => void;
  onCancelSearch: () => void;
}

function formatInrShort(value: number): string {
  if (!value || value <= 0) return 'INR / yr · optional';
  if (value >= 100000) {
    const lpa = value / 100000;
    return `₹${Number.isInteger(lpa) ? lpa : lpa.toFixed(1)} LPA`;
  }
  return `₹${value.toLocaleString('en-IN')} / yr`;
}

export const UserPreferencesCard: React.FC<UserPreferencesCardProps> = ({
  prefs,
  isSearching,
  streamState,
  onChange,
  onStartSearch,
  onCancelSearch,
}) => {
  const progressPct = Math.max(4, Math.round((streamState?.progress ?? 0.08) * 100));

  return (
    <section className="card preferences-card" aria-label="User Preferences">
      <div className="card-header" style={{ marginBottom: 0 }}>
        <h2 className="card-eyebrow">
          <SlidersHorizontal size={15} color="var(--primary)" />
          User Preferences
        </h2>
      </div>

      {/* Row 1: Job Roles & Keywords | Excluded Keywords */}
      <div className="prefs-row-top">
        <TagInput
          id="pref-roles"
          label="Job Roles & Keywords"
          hint="Press Enter"
          tags={prefs.roles}
          onChange={(roles) => onChange((p) => ({ ...p, roles }))}
          placeholder="e.g. Software Engineer, Python"
          presets={['Software Engineer', 'Backend Engineer', 'AI Engineer', 'Full Stack', 'ML Engineer']}
          hideSelectedPresets
        />

        <TagInput
          id="pref-excluded"
          label="Excluded Keywords"
          hint="Filtered out"
          variant="excluded"
          tags={prefs.excluded_keywords}
          onChange={(excluded_keywords) => onChange((p) => ({ ...p, excluded_keywords }))}
          placeholder="unpaid, apprenticeship..."
          presets={['unpaid', 'apprenticeship', 'intern', 'volunteer']}
          hideSelectedPresets
        />
      </div>

      {/* Row 2: Preferred Locations (wide) | Work mode (Remote roles only switch box) */}
      <div className="prefs-row-locations">
        <TagInput
          id="pref-locations"
          label="Preferred Locations"
          hint="Press Enter"
          tags={prefs.locations}
          onChange={(locations) => onChange((p) => ({ ...p, locations }))}
          placeholder="e.g. India, Bengaluru, Remote"
          presets={['India', 'Bengaluru', 'Chennai', 'Hyderabad', 'Remote']}
          hideSelectedPresets
        />

        <div className="field-group">
          <span className="field-label">Work mode</span>
          <label className="work-mode-box">
            <span>Remote roles only</span>
            <span
              role="switch"
              tabIndex={0}
              aria-checked={prefs.remote_only}
              className={`toggle-track ${prefs.remote_only ? 'on' : ''}`}
              onClick={(e) => {
                e.preventDefault();
                onChange((p) => ({ ...p, remote_only: !p.remote_only }));
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onChange((p) => ({ ...p, remote_only: !p.remote_only }));
                }
              }}
            >
              <span className="toggle-thumb" />
            </span>
          </label>
        </div>
      </div>

      {/* Row 3: Years of Experience | Experience Level | Minimum Salary */}
      <div className="prefs-row-metrics">
        <div className="field-group">
          <div className="field-label-row">
            <label className="field-label" htmlFor="pref-years">
              Years of Experience
            </label>
            <span className="field-accent">
              {prefs.experience_years} yr{prefs.experience_years === 1 ? '' : 's'}
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              className="btn btn-secondary stepper-btn"
              aria-label="Decrease experience years"
              onClick={() =>
                onChange((p) => ({ ...p, experience_years: Math.max(0, p.experience_years - 1) }))
              }
            >
              <Minus size={14} />
            </button>
            <input
              id="pref-years"
              type="number"
              min={0}
              max={35}
              className="input-control"
              style={{ textAlign: 'center', height: 38 }}
              value={prefs.experience_years}
              onChange={(e) =>
                onChange((p) => ({
                  ...p,
                  experience_years: Math.max(0, Math.min(35, Number(e.target.value) || 0)),
                }))
              }
            />
            <button
              type="button"
              className="btn btn-secondary stepper-btn"
              aria-label="Increase experience years"
              onClick={() =>
                onChange((p) => ({ ...p, experience_years: Math.min(35, p.experience_years + 1) }))
              }
            >
              <Plus size={14} />
            </button>
          </div>
        </div>

        <div className="field-group">
          <label className="field-label" htmlFor="pref-level">
            Experience Level
          </label>
          <select
            id="pref-level"
            className="select-control"
            style={{ height: 38 }}
            value={prefs.experience_level}
            onChange={(e) => onChange((p) => ({ ...p, experience_level: e.target.value }))}
          >
            <option value="Any">Any Level</option>
            <option value="Entry">Entry / New Grad</option>
            <option value="Mid">Mid Level</option>
            <option value="Senior">Senior</option>
            <option value="Lead">Lead / Staff / Principal</option>
          </select>
        </div>

        <div className="field-group">
          <div className="field-label-row">
            <label className="field-label" htmlFor="pref-salary">
              Minimum Salary
            </label>
            <span className="field-hint">{formatInrShort(prefs.min_salary)}</span>
          </div>
          <input
            id="pref-salary"
            type="number"
            min={0}
            step={100000}
            className="input-control"
            style={{ height: 38 }}
            value={prefs.min_salary === 0 ? '' : prefs.min_salary}
            onChange={(e) => {
              const raw = e.target.value.trim();
              onChange((p) => ({
                ...p,
                min_salary: raw === '' ? 0 : Math.max(0, Number(raw) || 0),
              }));
            }}
            placeholder="No minimum"
          />
        </div>
      </div>

      {/* Row 4: Full-Width Slider + Segmented Preset Strip */}
      <div className="field-group">
        <div className="field-label-row">
          <label className="field-label" htmlFor="pref-max-eval">
            Top Matches to Evaluate
          </label>
          <span className="field-accent">{prefs.max_eval_jobs} jobs</span>
        </div>

        <div className="prefs-slider-row">
          <input
            id="pref-max-eval"
            type="range"
            min={5}
            max={50}
            step={1}
            className="range-slider"
            value={prefs.max_eval_jobs}
            onChange={(e) =>
              onChange((p) => ({ ...p, max_eval_jobs: Number(e.target.value) }))
            }
          />
          <div className="segmented-presets" role="group" aria-label="Quick evaluate count presets">
            {[10, 21, 35, 50].map((val) => (
              <button
                key={val}
                type="button"
                className={`segmented-btn ${prefs.max_eval_jobs === val ? 'active' : ''}`}
                onClick={() => onChange((p) => ({ ...p, max_eval_jobs: val }))}
              >
                {val}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Row 5: Centered Action Button */}
      <div className="prefs-bottom-bar">
        {!isSearching ? (
          <button
            type="button"
            className="btn btn-primary prefs-search-cta"
            onClick={onStartSearch}
            disabled={prefs.roles.length === 0}
          >
            <Search size={15} />
            Search &amp; Rank Jobs
          </button>
        ) : (
          <button
            type="button"
            className="btn btn-secondary prefs-search-cta"
            onClick={onCancelSearch}
          >
            <Square size={14} />
            Cancel Search
          </button>
        )}
      </div>

      {isSearching && (
        <div className="progress-panel" role="status" aria-live="polite">
          <div className="progress-header">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <Loader2 size={15} className="spin" color="var(--primary)" />
              {streamState?.message || 'Starting multi-platform job discovery...'}
            </span>
            <span>{progressPct}%</span>
          </div>
          <div className="progress-bar-track">
            <div className="progress-bar-fill" style={{ width: `${progressPct}%` }} />
          </div>
          {streamState?.stats && Object.keys(streamState.stats).length > 0 && (
            <div className="chip-wrap">
              {typeof streamState.stats.discovered === 'number' && (
                <span className="chip muted">Discovered: {streamState.stats.discovered}</span>
              )}
              {typeof streamState.stats.filtered === 'number' && (
                <span className="chip muted">Eligible: {streamState.stats.filtered}</span>
              )}
              {typeof streamState.stats.shortlisted === 'number' && (
                <span className="chip muted">Shortlisted: {streamState.stats.shortlisted}</span>
              )}
              {typeof streamState.stats.scored === 'number' && (
                <span className="chip muted">AI Scored: {streamState.stats.scored}</span>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
};
