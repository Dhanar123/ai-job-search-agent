import React, { useState } from 'react';
import {
  AlertTriangle,
  Award,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  ExternalLink,
  FileText,
  GraduationCap,
  HelpCircle,
  Loader2,
  MapPin,
  Maximize2,
  Users,
} from 'lucide-react';
import type { CompanyAlumniResult, ValidatedJobResult } from '../types';

interface JobCardProps {
  item: ValidatedJobResult;
  companyAlumni?: CompanyAlumniResult;
  isSearchingCompany: boolean;
  alumniConfigured: boolean;
  onSearchCompanyAlumni: (companyName: string) => void;
  onOpenModal: (item: ValidatedJobResult) => void;
}

function getScoreTier(score: number): 'high' | 'mid' | 'low' {
  if (score >= 75) return 'high';
  if (score >= 50) return 'mid';
  return 'low';
}

function getEligibilityBadge(elig: string): { label: string; className: string } {
  const norm = elig.toLowerCase();
  if (norm === 'eligible') return { label: 'Eligible', className: 'eligible' };
  if (norm === 'potentially_eligible') {
    return { label: 'Potentially Eligible', className: 'potential' };
  }
  return { label: 'Ineligible', className: 'ineligible' };
}

function stripHtmlPreview(raw: string): string {
  if (!raw) return 'No detailed description was supplied by the portal.';
  const cleaned = raw
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || 'No detailed description was supplied by the portal.';
}

export const JobCard: React.FC<JobCardProps> = ({
  item,
  companyAlumni,
  isSearchingCompany,
  alumniConfigured,
  onSearchCompanyAlumni,
  onOpenModal,
}) => {
  const [jdExpanded, setJdExpanded] = useState(false);
  const [expandedEvidenceIds, setExpandedEvidenceIds] = useState<Record<number, boolean>>({});

  const { job, match } = item;
  const scoreRounded = Math.round(item.score);
  const scoreTier = getScoreTier(item.score);
  const eligBadge = getEligibilityBadge(String(item.eligibility));
  const applyHref = job.apply_url || job.url;

  const matchingSkills = match?.matching_skills ?? [];
  const missingSkills = match?.missing_or_unverified_skills ?? [];
  const rationale =
    match?.explanation || match?.reasoning || 'Scored against candidate skills and role criteria.';
  const jdPreview = stripHtmlPreview(job.description);

  const toggleEvidence = (idx: number) => {
    setExpandedEvidenceIds((prev) => ({ ...prev, [idx]: !prev[idx] }));
  };

  return (
    <article className="job-card">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {/* Header: Company, Source, Title, Score Pill */}
        <div className="job-card-top">
          <div style={{ minWidth: 0 }}>
            <div className="job-company-row">
              <span className="company-name">{job.company || 'Company'}</span>
              <span className="source-badge">{job.source}</span>
            </div>
            <h3 className="job-title">{job.title}</h3>
          </div>

          <div className={`score-pill ${scoreTier}`} title={`AI Match Score: ${item.score.toFixed(1)}/100`}>
            <span className="score-number">{scoreRounded}%</span>
            <span className="score-caption">Match</span>
          </div>
        </div>

        {/* Location & Date Meta */}
        <div className="job-meta-row">
          <span className="job-meta-item">
            <MapPin size={12} />
            {job.location || 'Location not specified'}
          </span>
          {job.posted_at && (
            <span className="job-meta-item">
              <Clock size={12} />
              {job.posted_at}
            </span>
          )}
        </div>

        {/* Status Badges */}
        <div className="badge-row">
          <span className={`status-badge ${eligBadge.className}`}>
            {eligBadge.label === 'Eligible' ? (
              <CheckCircle2 size={11} />
            ) : eligBadge.label === 'Potentially Eligible' ? (
              <HelpCircle size={11} />
            ) : (
              <AlertTriangle size={11} />
            )}
            {eligBadge.label}
          </span>

          <span
            className={`status-badge ${item.listing_status === 'open' ? 'open' : 'unverified'}`}
            title={item.status_reason || undefined}
          >
            {item.listing_status === 'open' ? 'Verified Open' : 'Unverified Status'}
          </span>
        </div>

        {/* Skills Chips */}
        {(matchingSkills.length > 0 || missingSkills.length > 0) && (
          <div className="chip-wrap">
            {matchingSkills.slice(0, 5).map((s) => (
              <span key={`m-${s}`} className="chip success">
                ✓ {s}
              </span>
            ))}
            {missingSkills.slice(0, 3).map((s) => (
              <span key={`u-${s}`} className="chip warning">
                ? {s}
              </span>
            ))}
          </div>
        )}

        {/* Match Rationale & Uncertainty Notes */}
        <p className="rationale-text">{rationale}</p>

        {item.uncertainty_notes.length > 0 && (
          <p className="uncertainty-box">
            <strong>Note:</strong> {item.uncertainty_notes[0]}
          </p>
        )}

        {/* Wireframe Core: Job Description + GCT Alumni Right Near JD With LinkedIn Link */}
        <div className="jd-alumni-stack">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ paddingLeft: 4 }}
              onClick={() => setJdExpanded((v) => !v)}
            >
              <FileText size={13} />
              {jdExpanded ? 'Hide Job Description' : 'Preview Job Description'}
              {jdExpanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
            </button>

            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => onOpenModal(item)}
              title="Open full job description & details"
            >
              <Maximize2 size={12} />
              Full JD
            </button>
          </div>

          {jdExpanded && (
            <div className="jd-drawer-box">
              {jdPreview.length > 900 ? `${jdPreview.slice(0, 900)}...` : jdPreview}
            </div>
          )}

          {/* Verified GCT Alumni Near JD */}
          <div className="alumni-inline-panel">
            <div className="alumni-panel-header">
              <h4 className="alumni-panel-title">
                <GraduationCap size={14} color="var(--accent)" />
                GCT Alumni at {job.company}
              </h4>

              {!companyAlumni && (
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  style={{ padding: '3px 9px', fontSize: 11.5 }}
                  disabled={isSearchingCompany}
                  onClick={() => onSearchCompanyAlumni(job.company)}
                  title={
                    alumniConfigured
                      ? `Search verified GCT alumni working at ${job.company}`
                      : `Search verified GCT alumni at ${job.company} (requires SERPER_API_KEY / TAVILY_API_KEY / BRAVE_API_KEY on backend)`
                  }
                >
                  {isSearchingCompany ? (
                    <>
                      <Loader2 size={12} className="spin" />
                      Finding...
                    </>
                  ) : (
                    <>
                      <Users size={12} />
                      Find Alumni
                    </>
                  )}
                </button>
              )}
            </div>

            {isSearchingCompany && !companyAlumni && (
              <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                Verifying GCT Coimbatore education &amp; current employment...
              </span>
            )}

            {!isSearchingCompany && !companyAlumni && (
              <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                {alumniConfigured
                  ? 'Click "Find Alumni" above or use batch discovery to reveal verified GCT LinkedIn profiles.'
                  : 'Alumni discovery requires SERPER_API_KEY / TAVILY_API_KEY / BRAVE_API_KEY on backend.'}
              </span>
            )}

            {companyAlumni && companyAlumni.verified_alumni.length > 0 && (
              <div className="alumni-list">
                {companyAlumni.verified_alumni.map((alum, idx) => {
                  const showEvidence = !!expandedEvidenceIds[idx];
                  return (
                    <div key={`${alum.full_name}-${idx}`} className="alumni-row">
                      <div className="alumni-row-head">
                        <div style={{ minWidth: 0 }}>
                          <p className="alumni-name">{alum.full_name}</p>
                          <p className="alumni-role">
                            {alum.designation || 'Team Member'}
                            {alum.current_employer ? ` • ${alum.current_employer}` : ''}
                          </p>
                        </div>

                        {alum.profile_url && (
                          <a
                            href={alum.profile_url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="linkedin-link"
                          >
                            LinkedIn
                            <ExternalLink size={11} />
                          </a>
                        )}
                      </div>

                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          fontSize: 11,
                          color: 'var(--text-muted)',
                        }}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                          <Award size={11} color="var(--success)" />
                          Confidence: {Math.round(alum.confidence_score * 100)}%
                        </span>

                        {(alum.education_evidence || alum.employment_evidence) && (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            style={{ padding: '1px 5px', fontSize: 11 }}
                            onClick={() => toggleEvidence(idx)}
                          >
                            {showEvidence ? 'Hide proof' : 'View proof'}
                          </button>
                        )}
                      </div>

                      {showEvidence && (
                        <div className="alumni-evidence">
                          {alum.education_evidence && (
                            <div style={{ marginBottom: 3 }}>
                              <strong>GCT Education:</strong> “{alum.education_evidence.quote}”
                            </div>
                          )}
                          {alum.employment_evidence && (
                            <div>
                              <strong>Employment:</strong> “{alum.employment_evidence.quote}”
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {companyAlumni && companyAlumni.verified_alumni.length === 0 && (
              <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                {companyAlumni.message || `No strictly verified GCT alumni found at ${job.company}.`}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Footer Apply CTA */}
      <div className="job-card-footer">
        {item.is_valid_https && applyHref ? (
          <a
            href={applyHref}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-primary btn-sm"
            style={{ width: '100%' }}
          >
            Apply on Company Portal
            <ExternalLink size={13} />
          </a>
        ) : (
          <span className="status-badge ineligible" style={{ width: '100%', justifyContent: 'center' }}>
            {item.url_error || 'Invalid or unverified HTTPS apply URL'}
          </span>
        )}
      </div>
    </article>
  );
};
