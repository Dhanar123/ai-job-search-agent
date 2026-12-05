import React, { useEffect, useMemo, useRef, useState } from 'react';
import { GraduationCap, Sparkles } from 'lucide-react';
import {
  downloadAlumniCsv,
  fetchHealth,
  parseResumeFile,
  runStreamingJobSearch,
  searchVerifiedAlumni,
} from './api/client';
import { CandidateProfileCard } from './components/CandidateProfileCard';
import { JobCard } from './components/JobCard';
import { JobDetailModal } from './components/JobDetailModal';
import { ResumeUploadCard } from './components/ResumeUploadCard';
import {
  type EligibilityFilter,
  ResultsToolbar,
  type SortOrder,
} from './components/ResultsToolbar';
import { UserPreferencesCard } from './components/UserPreferencesCard';
import type {
  AlumniPipelineReport,
  CandidateProfile,
  CompanyAlumniResult,
  HealthStatus,
  SearchPreferencesRequest,
  SearchResponsePayload,
  SearchStreamEvent,
  ValidatedJobResult,
} from './types';

function normalizeCompanyKey(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

function buildAlumniLookup(report: AlumniPipelineReport | null): Record<string, CompanyAlumniResult> {
  if (!report) return {};
  const map: Record<string, CompanyAlumniResult> = {};
  for (const entry of report.company_results) {
    const keys = [
      entry.company_group.canonical_name,
      entry.company_group.normalized_key,
      ...(entry.company_group.aliases || []),
    ];
    for (const rawKey of keys) {
      if (rawKey) {
        map[normalizeCompanyKey(rawKey)] = entry;
      }
    }
  }
  return map;
}

function mergeAlumniReports(
  existing: AlumniPipelineReport | null,
  incoming: AlumniPipelineReport,
): AlumniPipelineReport {
  if (!existing) return incoming;
  const byKey = new Map<string, CompanyAlumniResult>();

  for (const item of existing.company_results) {
    byKey.set(
      normalizeCompanyKey(item.company_group.canonical_name || item.company_group.normalized_key),
      item,
    );
  }
  for (const item of incoming.company_results) {
    byKey.set(
      normalizeCompanyKey(item.company_group.canonical_name || item.company_group.normalized_key),
      item,
    );
  }

  const mergedResults = Array.from(byKey.values());
  const totalVerified = mergedResults.reduce((acc, r) => acc + r.verified_alumni.length, 0);
  const companiesNoMatch = mergedResults.filter((r) => r.verified_alumni.length === 0).length;

  return {
    companies_evaluated: mergedResults.length,
    total_verified: totalVerified,
    companies_no_match: companiesNoMatch,
    api_calls_used: existing.api_calls_used + incoming.api_calls_used,
    company_results: mergedResults,
  };
}

export const App: React.FC = () => {
  const [health, setHealth] = useState<HealthStatus | null>(null);

  // Left Rail: Resume + Candidate Profile
  const [profile, setProfile] = useState<CandidateProfile | null>(null);
  const [resumeFilename, setResumeFilename] = useState<string | null>(null);
  const [resumeTextLength, setResumeTextLength] = useState<number | null>(null);
  const [isUploadingResume, setIsUploadingResume] = useState(false);
  const [resumeError, setResumeError] = useState<string | null>(null);

  // Top Right: User Preferences
  const [prefs, setPrefs] = useState<SearchPreferencesRequest>({
    roles: ['Software Engineer', 'Backend Engineer', 'AI Engineer'],
    locations: ['India', 'Bengaluru', 'Remote'],
    remote_only: false,
    min_salary: 0,
    experience_level: 'Any',
    experience_years: 1,
    max_eval_jobs: 21,
    excluded_keywords: ['unpaid', 'apprenticeship'],
    profile: null,
  });

  // Search Pipeline State
  const [isSearching, setIsSearching] = useState(false);
  const [streamState, setStreamState] = useState<SearchStreamEvent | null>(null);
  const [searchPayload, setSearchPayload] = useState<SearchResponsePayload | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  // Results Filters & UI Inspection
  const [eligibilityFilter, setEligibilityFilter] = useState<EligibilityFilter>('all');
  const [confirmedOpenOnly, setConfirmedOpenOnly] = useState(false);
  const [minScore, setMinScore] = useState(0);
  const [sortOrder, setSortOrder] = useState<SortOrder>('score_desc');
  const [activeDrawer, setActiveDrawer] = useState<'excluded' | 'alumni_audit' | null>(
    null,
  );
  const [modalJob, setModalJob] = useState<ValidatedJobResult | null>(null);

  // GCT Alumni Discovery State
  const [alumniReport, setAlumniReport] = useState<AlumniPipelineReport | null>(null);
  const [isBatchSearchingAlumni, setIsBatchSearchingAlumni] = useState(false);
  const [searchingCompanies, setSearchingCompanies] = useState<Record<string, boolean>>({});
  const [alumniError, setAlumniError] = useState<string | null>(null);

  useEffect(() => {
    fetchHealth()
      .then(setHealth)
      .catch(() => {
        // Ignore initial health hiccup when backend is starting up
      });
  }, []);

  const handleProfileChange = (nextProfile: CandidateProfile | null) => {
    setProfile(nextProfile);
    setPrefs((prev) => ({ ...prev, profile: nextProfile }));
    if (!nextProfile) {
      setResumeFilename(null);
      setResumeTextLength(null);
    }
  };

  const handleUploadResume = async (file: File) => {
    if (!file.name.toLowerCase().endsWith('.pdf')) {
      setResumeError('Please upload a PDF resume (.pdf).');
      return;
    }

    setResumeError(null);
    setIsUploadingResume(true);
    try {
      const result = await parseResumeFile(file);
      setResumeFilename(result.filename);
      setResumeTextLength(result.resume_text_length);
      setProfile(result.profile);

      // Sync parsed preferences cleanly into top-right controls
      const extracted = result.profile;
      const lvlRaw = (extracted.preferences?.experience_level || '').toLowerCase();
      let mappedLevel = 'Any';
      if (lvlRaw.includes('entry') || lvlRaw.includes('junior') || lvlRaw.includes('intern')) {
        mappedLevel = 'Entry';
      } else if (lvlRaw.includes('mid')) {
        mappedLevel = 'Mid';
      } else if (lvlRaw.includes('lead') || lvlRaw.includes('staff') || lvlRaw.includes('principal')) {
        mappedLevel = 'Lead';
      } else if (lvlRaw.includes('senior')) {
        mappedLevel = 'Senior';
      }

      setPrefs((prev) => ({
        ...prev,
        profile: extracted,
        roles:
          extracted.preferences?.preferred_roles?.length > 0
            ? extracted.preferences.preferred_roles
            : prev.roles,
        locations:
          extracted.preferences?.preferred_locations?.length > 0
            ? extracted.preferences.preferred_locations
            : prev.locations,
        experience_years:
          typeof extracted.total_experience_years === 'number' && extracted.total_experience_years > 0
            ? extracted.total_experience_years
            : prev.experience_years,
        experience_level: mappedLevel !== 'Any' ? mappedLevel : prev.experience_level,
      }));
    } catch (err) {
      setResumeError(err instanceof Error ? err.message : 'Failed to parse PDF resume.');
    } finally {
      setIsUploadingResume(false);
    }
  };

  const handleStartSearch = async () => {
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setSearchError(null);
    setAlumniError(null);
    setActiveDrawer(null);
    setIsSearching(true);
    setStreamState({
      status: 'running',
      step: 0,
      message: 'Initializing multi-platform portal discovery...',
      progress: 0.06,
      stats: {},
      error: null,
      result: null,
    });

    try {
      const payload = await runStreamingJobSearch(
        { ...prefs, profile },
        (ev) => setStreamState(ev),
        controller.signal,
      );
      setSearchPayload(payload);
      setAlumniReport(null);
      fetchHealth().then(setHealth).catch(() => {});
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setSearchError('Search was cancelled.');
      } else {
        setSearchError(err instanceof Error ? err.message : 'Job discovery failed.');
      }
    } finally {
      setIsSearching(false);
      abortControllerRef.current = null;
    }
  };

  const handleCancelSearch = () => {
    abortControllerRef.current?.abort();
    setIsSearching(false);
  };

  const alumniLookup = useMemo(() => buildAlumniLookup(alumniReport), [alumniReport]);

  const handleSearchCompanyAlumni = async (companyName: string) => {
    if (!searchPayload?.report.active_results.length) return;
    const key = normalizeCompanyKey(companyName);
    setAlumniError(null);
    setSearchingCompanies((prev) => ({ ...prev, [key]: true }));
    try {
      const report = await searchVerifiedAlumni(searchPayload.report.active_results, companyName);
      setAlumniReport((prev) => mergeAlumniReports(prev, report));
      const failed = report.company_results.find((r) => r.status === 'search_failed');
      if (failed) {
        setAlumniError(failed.message || `Alumni search failed for ${companyName}.`);
      } else if (report.companies_evaluated === 0) {
        setAlumniError(`Could not extract company details for ${companyName}.`);
      }
    } catch (err) {
      setAlumniError(
        err instanceof Error ? err.message : `Failed to verify GCT alumni for ${companyName}.`,
      );
    } finally {
      setSearchingCompanies((prev) => ({ ...prev, [key]: false }));
    }
  };

  const handleBatchFindAlumni = async () => {
    if (!searchPayload?.report.active_results.length) return;
    setAlumniError(null);
    setIsBatchSearchingAlumni(true);
    try {
      const report = await searchVerifiedAlumni(searchPayload.report.active_results, null);
      setAlumniReport((prev) => mergeAlumniReports(prev, report));
      const failed = report.company_results.find((r) => r.status === 'search_failed');
      if (failed && report.total_verified === 0) {
        setAlumniError(failed.message || 'Search API request failed for alumni discovery.');
      } else if (report.companies_evaluated === 0) {
        setAlumniError('No valid company names were extracted from the matched jobs.');
      }
    } catch (err) {
      setAlumniError(err instanceof Error ? err.message : 'Batch GCT alumni discovery failed.');
    } finally {
      setIsBatchSearchingAlumni(false);
    }
  };

  const handleDownloadCsv = async () => {
    if (!alumniReport) return;
    try {
      await downloadAlumniCsv(alumniReport);
    } catch (err) {
      setAlumniError(err instanceof Error ? err.message : 'Failed to export CSV.');
    }
  };

  const filteredAndSortedJobs = useMemo(() => {
    const active = searchPayload?.report.active_results ?? [];
    const filtered = active.filter((item) => {
      const elig = String(item.eligibility).toLowerCase();
      if (eligibilityFilter !== 'all' && elig !== eligibilityFilter) return false;
      if (confirmedOpenOnly && item.listing_status !== 'open') return false;
      if (item.score < minScore) return false;
      return true;
    });

    const eligRank: Record<string, number> = {
      eligible: 0,
      potentially_eligible: 1,
      ineligible: 2,
    };

    return [...filtered].sort((a, b) => {
      if (sortOrder === 'score_desc') return b.score - a.score;
      if (sortOrder === 'score_asc') return a.score - b.score;
      if (sortOrder === 'eligibility') {
        const diff =
          (eligRank[String(a.eligibility).toLowerCase()] ?? 9) -
          (eligRank[String(b.eligibility).toLowerCase()] ?? 9);
        return diff !== 0 ? diff : b.score - a.score;
      }
      return a.job.company.localeCompare(b.job.company);
    });
  }, [searchPayload, eligibilityFilter, confirmedOpenOnly, minScore, sortOrder]);

  const toggleDrawer = (drawer: 'excluded' | 'alumni_audit') => {
    setActiveDrawer((curr) => (curr === drawer ? null : drawer));
  };

  const modalCompanyAlumni = modalJob
    ? alumniLookup[normalizeCompanyKey(modalJob.job.company)]
    : undefined;

  return (
    <div className="app-shell">
      {/* Centered Header */}
      <header className="top-header">
        <h1 className="brand-title">AI JOB SEARCH AGENT</h1>
      </header>

      {/* Top Wireframe Split: Top-Left (Replace Resume + Candidate Profile) | Top-Right (User Preferences) */}
      <div className="workspace-top-grid">
        <aside className="left-rail">
          <ResumeUploadCard
            filename={resumeFilename}
            textLength={resumeTextLength}
            isUploading={isUploadingResume}
            error={resumeError}
            onUploadFile={handleUploadResume}
          />
          <CandidateProfileCard profile={profile} onUpdateProfile={handleProfileChange} />
        </aside>

        <UserPreferencesCard
          prefs={prefs}
          isSearching={isSearching}
          streamState={streamState}
          onChange={setPrefs}
          onStartSearch={handleStartSearch}
          onCancelSearch={handleCancelSearch}
        />
      </div>

      {searchError && (
        <div className="alert-banner error" style={{ marginBottom: 18 }}>
          <span>{searchError}</span>
        </div>
      )}

      {/* Bottom Wireframe Band: JOBS WITH RANKINGS AND ALUMNI in 3-Column Card Grid */}
      <section className="results-section" aria-label="Jobs With Rankings and Alumni">
        <div className="results-section-header">
          <h2 className="results-title">
            <Sparkles size={16} color="var(--accent)" />
            Jobs With Rankings &amp; Alumni
          </h2>

          {alumniReport && (
            <span className="status-pill">
              <GraduationCap size={13} color="var(--success)" />
              {alumniReport.total_verified} verified GCT alumni across{' '}
              {alumniReport.companies_evaluated} compan
              {alumniReport.companies_evaluated === 1 ? 'y' : 'ies'}
            </span>
          )}
        </div>

        {alumniError && (
          <div className="alert-banner warning" style={{ marginBottom: 14 }}>
            <span>{alumniError}</span>
          </div>
        )}

        <ResultsToolbar
          stats={searchPayload?.stats ?? null}
          report={searchPayload?.report ?? null}
          filteredCount={filteredAndSortedJobs.length}
          eligibilityFilter={eligibilityFilter}
          confirmedOpenOnly={confirmedOpenOnly}
          minScore={minScore}
          sortOrder={sortOrder}
          alumniReport={alumniReport}
          isBatchSearchingAlumni={isBatchSearchingAlumni}
          alumniConfigured={health?.alumni_configured ?? true}
          activeDrawer={activeDrawer}
          onEligibilityFilterChange={setEligibilityFilter}
          onConfirmedOpenOnlyChange={setConfirmedOpenOnly}
          onMinScoreChange={setMinScore}
          onSortOrderChange={setSortOrder}
          onBatchFindAlumni={handleBatchFindAlumni}
          onDownloadCsv={handleDownloadCsv}
          onToggleDrawer={toggleDrawer}
        />

        {/* Secondary Inspection Drawers */}
        {activeDrawer === 'excluded' && searchPayload && (
          <div className="drawer-panel">
            <h3 className="card-eyebrow" style={{ marginBottom: 8 }}>
              Excluded Postings ({searchPayload.report.excluded_results.length})
            </h3>
            <div className="drawer-list">
              {searchPayload.report.excluded_results.map((ex, idx) => (
                <div key={idx} className="drawer-row">
                  <div>
                    <strong>{ex.job.title}</strong> — {ex.job.company}
                  </div>
                  <span className="status-badge ineligible">
                    {ex.exclusion_reason || ex.listing_status}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {activeDrawer === 'alumni_audit' && alumniReport && (
          <div className="drawer-panel">
            <h3 className="card-eyebrow" style={{ marginBottom: 8 }}>
              Strict Verification Rejected Candidates (Precision Audit)
            </h3>
            <div className="drawer-list">
              {alumniReport.company_results.flatMap((cr) =>
                cr.rejected_candidates.map((cand, idx) => (
                  <div key={`${cr.company_group.canonical_name}-${idx}`} className="drawer-row">
                    <div>
                      <strong>{cand.full_name}</strong> ({cr.company_group.canonical_name})
                    </div>
                    <span className="status-badge unverified">
                      {cand.reject_reasons.join('; ') || 'Insufficient GCT / employment proof'}
                    </span>
                  </div>
                )),
              )}
            </div>
          </div>
        )}

        {/* 3-Column Job Cards Grid or Calm Empty States */}
        {!searchPayload ? (
          <div className="empty-state">
            <p style={{ margin: '0 0 6px', fontSize: 15, fontWeight: 600, color: 'var(--text-primary)' }}>
              Ready to discover &amp; rank open roles
            </p>
            <p style={{ margin: 0, fontSize: 13 }}>
              Upload your PDF resume on the top-left, refine your roles &amp; preferences on the top-right, and click <strong>Search &amp; Rank Jobs</strong>.
            </p>
          </div>
        ) : filteredAndSortedJobs.length === 0 ? (
          <div className="empty-state">
            <p style={{ margin: '0 0 6px', fontSize: 15, fontWeight: 600, color: 'var(--text-primary)' }}>
              No active roles match your current filter sliders
            </p>
            <p style={{ margin: 0, fontSize: 13 }}>
              Try lowering the Min Score slider, switching Eligibility to All, or relaxing excluded keywords above.
            </p>
          </div>
        ) : (
          <div className="jobs-grid">
            {filteredAndSortedJobs.map((item, idx) => {
              const companyKey = normalizeCompanyKey(item.job.company);
              return (
                <JobCard
                  key={`${item.job.url}-${idx}`}
                  item={item}
                  companyAlumni={alumniLookup[companyKey]}
                  isSearchingCompany={!!searchingCompanies[companyKey] || isBatchSearchingAlumni}
                  alumniConfigured={health?.alumni_configured ?? true}
                  onSearchCompanyAlumni={handleSearchCompanyAlumni}
                  onOpenModal={setModalJob}
                />
              );
            })}
          </div>
        )}
      </section>

      <JobDetailModal
        item={modalJob}
        companyAlumni={modalCompanyAlumni}
        onClose={() => setModalJob(null)}
      />
    </div>
  );
};

export default App;
