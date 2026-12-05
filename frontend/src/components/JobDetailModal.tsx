import React, { useEffect } from 'react';
import { ExternalLink, GraduationCap, MapPin, X } from 'lucide-react';
import type { CompanyAlumniResult, ValidatedJobResult } from '../types';

interface JobDetailModalProps {
  item: ValidatedJobResult | null;
  companyAlumni?: CompanyAlumniResult;
  onClose: () => void;
}

function cleanDescription(raw: string): string {
  if (!raw) return 'No detailed job description returned by the portal.';
  return raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export const JobDetailModal: React.FC<JobDetailModalProps> = ({
  item,
  companyAlumni,
  onClose,
}) => {
  useEffect(() => {
    if (!item) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [item, onClose]);

  if (!item) return null;

  const { job, match } = item;
  const applyHref = job.apply_url || job.url;

  return (
    <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true">
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="card-header">
          <div>
            <div className="job-company-row">
              <span className="company-name">{job.company}</span>
              <span className="source-badge">{job.source}</span>
              <span className="status-badge open">{Math.round(item.score)}% AI Match</span>
            </div>
            <h2 style={{ margin: '4px 0 0', fontSize: 19, color: 'var(--text-primary)' }}>
              {job.title}
            </h2>
            <p className="profile-meta" style={{ display: 'flex', alignItems: 'center', gap: 5, marginTop: 4 }}>
              <MapPin size={13} />
              {job.location || 'Location not specified'}
              {job.posted_at ? ` • ${job.posted_at}` : ''}
            </p>
          </div>

          <button
            type="button"
            className="btn btn-secondary btn-sm"
            aria-label="Close job details"
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {match?.explanation && (
            <div className="alert-banner info">
              <div>
                <strong>AI Fit Assessment:</strong> {match.explanation}
                {match.reasoning && (
                  <p style={{ margin: '6px 0 0', fontSize: 12.5, color: 'var(--text-secondary)' }}>
                    {match.reasoning}
                  </p>
                )}
              </div>
            </div>
          )}

          <div>
            <p className="profile-section-label">Full Job Description</p>
            <div
              className="jd-drawer-box"
              style={{ maxHeight: 280, lineHeight: 1.6, fontSize: 13 }}
            >
              {cleanDescription(job.description)}
            </div>
          </div>

          {companyAlumni && companyAlumni.verified_alumni.length > 0 && (
            <div className="alumni-inline-panel">
              <h4 className="alumni-panel-title">
                <GraduationCap size={14} color="var(--accent)" />
                Verified GCT Alumni at {job.company}
              </h4>
              <div className="alumni-list">
                {companyAlumni.verified_alumni.map((alum, idx) => (
                  <div key={idx} className="alumni-row">
                    <div className="alumni-row-head">
                      <div>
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
                          LinkedIn <ExternalLink size={11} />
                        </a>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {match?.disclaimer && (
            <p style={{ margin: 0, fontSize: 11.5, color: 'var(--text-muted)' }}>
              {match.disclaimer}
            </p>
          )}

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, paddingTop: 6 }}>
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              Close
            </button>
            {item.is_valid_https && applyHref && (
              <a
                href={applyHref}
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-primary"
              >
                Apply on Company Portal <ExternalLink size={14} />
              </a>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
