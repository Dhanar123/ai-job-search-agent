import React from 'react';
import {
  Download,
  EyeOff,
  Loader2,
  ShieldAlert,
  Users,
} from 'lucide-react';
import type { AlumniPipelineReport, SearchStats, ValidationReport } from '../types';

export type SortOrder = 'score_desc' | 'score_asc' | 'eligibility' | 'company_asc';
export type EligibilityFilter = 'all' | 'eligible' | 'potentially_eligible' | 'ineligible';

interface ResultsToolbarProps {
  stats: SearchStats | null;
  report: ValidationReport | null;
  filteredCount: number;
  eligibilityFilter: EligibilityFilter;
  confirmedOpenOnly: boolean;
  minScore: number;
  sortOrder: SortOrder;
  alumniReport: AlumniPipelineReport | null;
  isBatchSearchingAlumni: boolean;
  alumniConfigured: boolean;
  activeDrawer: 'excluded' | 'alumni_audit' | null;
  onEligibilityFilterChange: (value: EligibilityFilter) => void;
  onConfirmedOpenOnlyChange: (value: boolean) => void;
  onMinScoreChange: (value: number) => void;
  onSortOrderChange: (value: SortOrder) => void;
  onBatchFindAlumni: () => void;
  onDownloadCsv: () => void;
  onToggleDrawer: (drawer: 'excluded' | 'alumni_audit') => void;
}

export const ResultsToolbar: React.FC<ResultsToolbarProps> = ({
  stats,
  report,
  filteredCount,
  eligibilityFilter,
  confirmedOpenOnly,
  minScore,
  sortOrder,
  alumniReport,
  isBatchSearchingAlumni,
  alumniConfigured,
  activeDrawer,
  onEligibilityFilterChange,
  onConfirmedOpenOnlyChange,
  onMinScoreChange,
  onSortOrderChange,
  onBatchFindAlumni,
  onDownloadCsv,
  onToggleDrawer,
}) => {
  const excludedCount = report?.excluded_results.length ?? 0;
  const rejectedAlumniCount = alumniReport
    ? alumniReport.company_results.reduce((acc, r) => acc + r.rejected_candidates.length, 0)
    : 0;
  const totalVerifiedAlumni = alumniReport?.total_verified ?? 0;

  return (
    <>
      {stats && (
        <div className="metrics-strip">
          <div className="metric-tile">
            <div className="metric-value">{stats.discovered.toLocaleString()}</div>
            <div className="metric-label">Portals Discovered</div>
          </div>
          <div className="metric-tile">
            <div className="metric-value">{stats.filtered.toLocaleString()}</div>
            <div className="metric-label">Criteria Passed</div>
          </div>
          <div className="metric-tile">
            <div className="metric-value">{stats.scored.toLocaleString()}</div>
            <div className="metric-label">Scored by AI</div>
          </div>
          <div className="metric-tile">
            <div className="metric-value" style={{ color: 'var(--success)' }}>
              {stats.active_matches.toLocaleString()}
            </div>
            <div className="metric-label">Active Matches</div>
          </div>
          <div className="metric-tile">
            <div className="metric-value">{stats.excluded.toLocaleString()}</div>
            <div className="metric-label">Excluded / Closed</div>
          </div>
        </div>
      )}

      {report && (
        <div className="toolbar-panel">
          <div className="toolbar-filters">
            <div className="field-group" style={{ minWidth: 165 }}>
              <label className="field-label" htmlFor="filter-eligibility">
                Eligibility
              </label>
              <select
                id="filter-eligibility"
                className="select-control"
                value={eligibilityFilter}
                onChange={(e) => onEligibilityFilterChange(e.target.value as EligibilityFilter)}
              >
                <option value="all">All Eligibility</option>
                <option value="eligible">Eligible Only</option>
                <option value="potentially_eligible">Potentially Eligible</option>
                <option value="ineligible">Ineligible Only</option>
              </select>
            </div>

            <div className="field-group" style={{ minWidth: 185 }}>
              <label className="field-label" htmlFor="filter-sort">
                Sort By ({filteredCount} shown)
              </label>
              <select
                id="filter-sort"
                className="select-control"
                value={sortOrder}
                onChange={(e) => onSortOrderChange(e.target.value as SortOrder)}
              >
                <option value="score_desc">Match Score: High to Low</option>
                <option value="score_asc">Match Score: Low to High</option>
                <option value="eligibility">Eligibility Priority</option>
                <option value="company_asc">Company (A to Z)</option>
              </select>
            </div>

            <div className="field-group" style={{ minWidth: 155 }}>
              <div className="field-label-row">
                <label className="field-label" htmlFor="filter-min-score">
                  Min Score
                </label>
                <span className="field-hint">{minScore}%+</span>
              </div>
              <input
                id="filter-min-score"
                type="range"
                min={0}
                max={95}
                step={5}
                className="range-slider"
                value={minScore}
                onChange={(e) => onMinScoreChange(Number(e.target.value))}
              />
            </div>

            <label className="toggle-row" style={{ paddingBottom: 7 }}>
              <span
                role="switch"
                tabIndex={0}
                aria-checked={confirmedOpenOnly}
                className={`toggle-track ${confirmedOpenOnly ? 'on' : ''}`}
                onClick={() => onConfirmedOpenOnlyChange(!confirmedOpenOnly)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onConfirmedOpenOnlyChange(!confirmedOpenOnly);
                  }
                }}
              >
                <span className="toggle-thumb" />
              </span>
              <span>Confirmed Open Only</span>
            </label>
          </div>

          <div className="toolbar-actions">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={
                isBatchSearchingAlumni ||
                report.active_results.length === 0
              }
              onClick={onBatchFindAlumni}
              title={
                alumniConfigured
                  ? 'Find verified GCT alumni across all matched companies'
                  : 'Find verified GCT alumni (requires SERPER_API_KEY / TAVILY_API_KEY / BRAVE_API_KEY on backend)'
              }
            >
              {isBatchSearchingAlumni ? (
                <>
                  <Loader2 size={14} className="spin" />
                  Finding All Alumni...
                </>
              ) : (
                <>
                  <Users size={14} />
                  Find GCT Alumni (All)
                </>
              )}
            </button>

            {totalVerifiedAlumni > 0 && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={onDownloadCsv}
              >
                <Download size={14} />
                Export Alumni CSV ({totalVerifiedAlumni})
              </button>
            )}

            {excludedCount > 0 && (
              <button
                type="button"
                className={`btn btn-sm ${
                  activeDrawer === 'excluded' ? 'btn-primary' : 'btn-outline'
                }`}
                onClick={() => onToggleDrawer('excluded')}
              >
                <EyeOff size={13} />
                Excluded ({excludedCount})
              </button>
            )}

            {rejectedAlumniCount > 0 && (
              <button
                type="button"
                className={`btn btn-sm ${
                  activeDrawer === 'alumni_audit' ? 'btn-primary' : 'btn-outline'
                }`}
                onClick={() => onToggleDrawer('alumni_audit')}
              >
                <ShieldAlert size={13} />
                Rejected Audit ({rejectedAlumniCount})
              </button>
            )}
          </div>
        </div>
      )}
    </>
  );
};
