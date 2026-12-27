export interface Experience {
  title: string;
  company: string;
  location: string;
  start_date: string;
  end_date: string;
  highlights: string[];
}

export interface Education {
  degree: string;
  field_of_study: string;
  institution: string;
  graduation_date: string;
}

export interface Project {
  name: string;
  description: string;
  technologies: string[];
}

export interface Preferences {
  preferred_roles: string[];
  preferred_locations: string[];
  salary_expectation: string;
  experience_level: string;
}

export interface CandidateProfile {
  name: string;
  email: string;
  phone: string;
  location: string;
  summary: string;
  skills: string[];
  experience: Experience[];
  total_experience_years: number;
  education: Education[];
  projects: Project[];
  certifications: string[];
  languages: string[];
  preferences: Preferences;
}

export interface HealthStatus {
  status: string;
  ai_provider: string;
  ai_model: string;
  ai_configured: boolean;
  search_provider: string;
  alumni_configured: boolean;
  portals_active: number;
  portal_summary: Record<string, unknown>;
}

export interface ResumeParseResponse {
  filename: string;
  resume_text_length: number;
  profile: CandidateProfile;
}

export interface JobPosting {
  title: string;
  company: string;
  location: string;
  url: string;
  apply_url: string;
  source: string;
  description: string;
  posted_at: string;
}

export type AIEligibility = 'eligible' | 'potentially_eligible' | 'ineligible';
export type ListingStatus = 'open' | 'closed' | 'unverified' | 'invalid_url';

export interface MatchResult {
  job: JobPosting;
  score: number;
  eligibility: AIEligibility;
  matching_skills: string[];
  missing_or_unverified_skills: string[];
  explanation: string;
  reasoning: string;
  explicit_eligibility: string;
  error: string | null;
  disclaimer: string;
}

export interface ValidatedJobResult {
  job: JobPosting;
  match: MatchResult | null;
  listing_status: ListingStatus;
  status_verification_method: string;
  status_reason: string;
  is_valid_https: boolean;
  url_error: string | null;
  is_duplicate: boolean;
  score: number;
  eligibility: AIEligibility | string;
  uncertainty_notes: string[];
  decision: 'include' | 'exclude';
  exclusion_reason: string | null;
}

export interface ValidationReport {
  active_results: ValidatedJobResult[];
  excluded_results: ValidatedJobResult[];
  total_evaluated: number;
  open_count: number;
  unverified_count: number;
  closed_count: number;
  invalid_url_count: number;
  duplicate_count: number;
}

export interface SearchStats {
  discovered: number;
  filtered: number;
  shortlisted: number;
  enriched: number;
  scored: number;
  active_matches: number;
  excluded: number;
}

export interface ScanErrorItem {
  provider: string;
  identifier: string;
  error: string;
}

export interface SearchResponsePayload {
  report: ValidationReport;
  stats: SearchStats;
  scan_errors: Array<ScanErrorItem | string>;
  model: string;
}

export interface SearchPreferencesRequest {
  roles: string[];
  locations: string[];
  remote_only: boolean;
  min_salary: number;
  experience_level: string;
  experience_years: number;
  max_eval_jobs: number;
  excluded_keywords: string[];
  profile: CandidateProfile | null;
}

export interface SearchStreamEvent {
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  step: number;
  message: string;
  progress: number;
  stats: Partial<SearchStats>;
  partial_results?: ValidatedJobResult[];
  error: string | null;
  result: SearchResponsePayload | null;
}

export interface EvidenceItem {
  source_url: string;
  quote: string;
  source_type: string;
  date_checked: string;
}

export interface EducationRecord {
  institution: string;
  degree: string | null;
  years: string | null;
}

export interface AlumniCandidate {
  full_name: string;
  education: EducationRecord | null;
  current_employer: string | null;
  designation: string | null;
  profile_url: string | null;
  evidence: EvidenceItem[];
  education_evidence: EvidenceItem | null;
  employment_evidence: EvidenceItem | null;
  status: 'verified' | 'rejected' | 'unverified';
  reject_reasons: string[];
  verification_notes: string;
  confidence_score: number;
}

export interface CompanyGroup {
  canonical_name: string;
  normalized_key: string;
  aliases: string[];
  job_urls: string[];
  sources: string[];
}

export interface CompanyAlumniResult {
  company_group: CompanyGroup;
  status: 'verified_alumni_found' | 'no_verified_alumni' | 'search_failed' | string;
  verified_alumni: AlumniCandidate[];
  rejected_candidates: AlumniCandidate[];
  message: string;
  queries_executed: string[];
}

export interface AlumniPipelineReport {
  companies_evaluated: number;
  total_verified: number;
  companies_no_match: number;
  api_calls_used: number;
  company_results: CompanyAlumniResult[];
}
