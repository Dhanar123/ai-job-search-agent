import { useEffect, useMemo, useRef, useState } from "react";
import {
  fetchSampleResumeFile,
  parseResumeFile,
  runStreamingJobSearch,
  searchVerifiedAlumni,
} from "./api/client";
import type {
  CandidateProfile,
  CompanyAlumniResult,
  ValidatedJobResult,
} from "./types";

const STEPS = [
  "Reading resume",
  "Filling preferences",
  "Searching jobs",
  "Finding alumni",
];
const PAY = ["₹4–7 LPA", "₹7–12 LPA", "₹12+ LPA"] as const;
const EXP_LEVELS = ["Entry", "Mid", "Senior", "Lead"] as const;

type PayBand = (typeof PAY)[number] | "";

interface MissingFlags {
  roles: boolean;
  cities: boolean;
  skills: boolean;
  experience: boolean;
  salary: boolean;
}

interface ParsedSalaryLpa {
  minLpa: number;
  maxLpa: number;
  label: string;
}

function cleanUnique(values: string[] | undefined | null): string[] {
  if (!values) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const val = raw.trim();
    const key = val.toLowerCase();
    if (val && !seen.has(key)) {
      seen.add(key);
      out.push(val);
    }
  }
  return out;
}

function parseCommaEntries(raw: string): string[] {
  return cleanUnique(raw.split(","));
}

function normalizeCompanyKey(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
}

function buildAlumniLookup(
  results: CompanyAlumniResult[],
): Record<string, CompanyAlumniResult> {
  const map: Record<string, CompanyAlumniResult> = {};
  for (const entry of results) {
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

function mapExperienceLevel(raw: string): string {
  const lower = raw.trim().toLowerCase();
  if (!lower) return "Any";
  if (lower.includes("entry") || lower.includes("junior") || lower.includes("intern")) {
    return "Entry";
  }
  if (lower.includes("mid")) return "Mid";
  if (lower.includes("lead") || lower.includes("staff") || lower.includes("principal")) {
    return "Lead";
  }
  if (lower.includes("senior")) return "Senior";
  return raw.trim();
}

function extractSalaryLpaFromText(text: string): ParsedSalaryLpa | null {
  if (!text) return null;

  const lpaRange = text.match(
    /(?:₹|rs\.?|inr)?\s*(\d+(?:\.\d+)?)\s*(?:-|–|to)\s*(?:₹|rs\.?|inr)?\s*(\d+(?:\.\d+)?)\s*(?:lpa|lakhs?|lacs?)/i,
  );
  if (lpaRange) {
    const a = parseFloat(lpaRange[1]);
    const b = parseFloat(lpaRange[2]);
    if (!Number.isNaN(a) && !Number.isNaN(b)) {
      const minLpa = Math.min(a, b);
      const maxLpa = Math.max(a, b);
      return { minLpa, maxLpa, label: `₹${minLpa}–${maxLpa} LPA` };
    }
  }

  const singleLpa = text.match(
    /(?:salary|compensation|package|ctc|pay)?\s*(?:is|:|\b)\s*(?:₹|rs\.?|inr)?\s*(\d+(?:\.\d+)?)\s*(?:lpa|lakhs?|lacs?)/i,
  );
  if (singleLpa) {
    const val = parseFloat(singleLpa[1]);
    if (!Number.isNaN(val) && val > 0) {
      return { minLpa: val, maxLpa: val, label: `₹${val} LPA` };
    }
  }

  const usdRange = text.match(
    /\$\s*(\d{2,3}(?:,\d{3})*(?:\.\d+)?)\s*([kK])?\s*(?:-|–|to)\s*\$\s*(\d{2,3}(?:,\d{3})*(?:\.\d+)?)\s*([kK])?/,
  );
  if (usdRange) {
    const parseUsd = (numStr: string, kFlag?: string) => {
      const base = parseFloat(numStr.replace(/,/g, ""));
      return kFlag ? base * 1000 : base;
    };
    const u1 = parseUsd(usdRange[1], usdRange[2]);
    const u2 = parseUsd(usdRange[3], usdRange[4]);
    const lowUsd = Math.min(u1, u2);
    const highUsd = Math.max(u1, u2);
    if (lowUsd >= 15000 && highUsd >= 15000) {
      return {
        minLpa: (lowUsd * 83) / 100000,
        maxLpa: (highUsd * 83) / 100000,
        label: `$${Math.round(lowUsd / 1000)}k–$${Math.round(highUsd / 1000)}k`,
      };
    }
  }

  const inrRange = text.match(
    /(?:₹|rs\.?|inr)\s*(\d{1,3}(?:,\d{2,3})+|\d{6,8})\s*(?:-|–|to)\s*(?:₹|rs\.?|inr)?\s*(\d{1,3}(?:,\d{2,3})+|\d{6,8})/i,
  );
  if (inrRange) {
    const v1 = parseFloat(inrRange[1].replace(/,/g, ""));
    const v2 = parseFloat(inrRange[2].replace(/,/g, ""));
    if (v1 >= 100000 && v2 >= 100000) {
      const minLpa = Number((Math.min(v1, v2) / 100000).toFixed(1));
      const maxLpa = Number((Math.max(v1, v2) / 100000).toFixed(1));
      return { minLpa, maxLpa, label: `₹${minLpa}–${maxLpa} LPA` };
    }
  }

  return null;
}

function extractExpFromText(text: string): string {
  if (!text) return "";
  const range = text.match(
    /(\d+)\s*(?:-|–|to)\s*(\d+)\+?\s*(?:years?|yrs?)(?:\s+of)?\s+experience/i,
  );
  if (range) return `${range[1]}–${range[2]} yrs`;
  const single = text.match(
    /(?:at least|minimum of|\b)?\s*(\d+)\+?\s*(?:years?|yrs?)(?:\s+of)?\s+(?:relevant\s+)?experience/i,
  );
  if (single) return `${single[1]}+ yrs`;
  return "";
}

function extractJobTypeFromText(text: string): string {
  const lower = text.toLowerCase();
  if (/\bfull[- ]time\b/.test(lower)) return "Full-time";
  if (/\bpart[- ]time\b/.test(lower)) return "Part-time";
  if (/\bcontract(?:or)?\b/.test(lower)) return "Contract";
  if (/\binternship\b|\bintern\b/.test(lower)) return "Internship";
  return "";
}

function matchesPayBand(sal: ParsedSalaryLpa, band: PayBand): boolean {
  if (!band) return true;
  if (band === "₹4–7 LPA") return sal.maxLpa >= 4 && sal.minLpa <= 7;
  if (band === "₹7–12 LPA") return sal.maxLpa >= 7 && sal.minLpa <= 12;
  if (band === "₹12+ LPA") return sal.maxLpa >= 12;
  return true;
}

function getLinkedInUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!/^https?:\/\//i.test(trimmed)) return null;
  if (!/linkedin\.com\//i.test(trimmed)) return null;
  return trimmed;
}

export default function App() {
  const [phase, setPhase] = useState<number>(0); // 0 upload, 1-4 working, 5 done
  const [fileName, setFileName] = useState("");
  const [lastFile, setLastFile] = useState<File | null>(null);

  const [profile, setProfile] = useState<CandidateProfile | null>(null);
  const [roles, setRoles] = useState<string[]>([]);
  const [cities, setCities] = useState<string[]>([]);
  const [skills, setSkills] = useState<string[]>([]);
  const [expLevel, setExpLevel] = useState("");
  const [expYears, setExpYears] = useState(0);
  const [resumeSalary, setResumeSalary] = useState("");
  const [missing, setMissing] = useState<MissingFlags>({
    roles: false,
    cities: false,
    skills: false,
    experience: false,
    salary: false,
  });

  const [roleDraft, setRoleDraft] = useState("");
  const [cityDraft, setCityDraft] = useState("");
  const [skillDraft, setSkillDraft] = useState("");
  const [yearsDraft, setYearsDraft] = useState("");

  const [pay, setPay] = useState<PayBand>("");
  const [saved, setSaved] = useState<Record<string, boolean>>({});
  const [open, setOpen] = useState<Record<string, boolean>>({});

  const [rawJobs, setRawJobs] = useState<ValidatedJobResult[]>([]);
  const [alumniMap, setAlumniMap] = useState<Record<string, CompanyAlumniResult>>({});

  const [uploadError, setUploadError] = useState<string | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [alumniError, setAlumniError] = useState<string | null>(null);

  const parseAbortRef = useRef<AbortController | null>(null);
  const searchAbortRef = useRef<AbortController | null>(null);
  const alumniAbortRef = useRef<AbortController | null>(null);
  const reSearchTimerRef = useRef<number | null>(null);
  const activeRunIdRef = useRef(0);

  const abortAllRequests = () => {
    activeRunIdRef.current += 1;
    if (reSearchTimerRef.current !== null) {
      window.clearTimeout(reSearchTimerRef.current);
      reSearchTimerRef.current = null;
    }
    parseAbortRef.current?.abort();
    searchAbortRef.current?.abort();
    alumniAbortRef.current?.abort();
    parseAbortRef.current = null;
    searchAbortRef.current = null;
    alumniAbortRef.current = null;
  };

  useEffect(() => abortAllRequests, []);

  const runAlumniStep = async (
    jobsToCheck: ValidatedJobResult[],
    runId: number,
  ) => {
    alumniAbortRef.current?.abort();
    const controller = new AbortController();
    alumniAbortRef.current = controller;
    setAlumniError(null);
    setPhase(4);

    try {
      const report = await searchVerifiedAlumni(jobsToCheck, null, controller.signal);
      if (runId !== activeRunIdRef.current) return;
      setAlumniMap(buildAlumniLookup(report.company_results));
      const failed = report.company_results.find((c) => c.status === "search_failed");
      if (failed && report.total_verified === 0) {
        setAlumniError(failed.message || "Alumni verification failed.");
      }
      setPhase(5);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      if (runId !== activeRunIdRef.current) return;
      setAlumniError(
        err instanceof Error ? err.message : "Failed to find verified GCT alumni.",
      );
      setPhase(5);
    }
  };

  const runJobSearchStep = async (
    nextRoles: string[],
    nextCities: string[],
    nextSkills: string[],
    nextExpLevel: string,
    nextExpYears: number,
    baseProfile: CandidateProfile | null,
    runId: number,
  ) => {
    searchAbortRef.current?.abort();
    alumniAbortRef.current?.abort();
    const controller = new AbortController();
    searchAbortRef.current = controller;

    setSearchError(null);
    setAlumniError(null);
    setAlumniMap({});
    setPhase(3);

    const mappedLevel = mapExperienceLevel(nextExpLevel);
    const updatedProfile: CandidateProfile | null = baseProfile
      ? {
          ...baseProfile,
          skills: nextSkills,
          total_experience_years: nextExpYears,
          preferences: {
            ...baseProfile.preferences,
            preferred_roles: nextRoles,
            preferred_locations: nextCities,
            experience_level: mappedLevel === "Any" ? "" : mappedLevel,
          },
        }
      : null;

    const onlyRemote =
      nextCities.length === 1 && nextCities[0].trim().toLowerCase() === "remote";
    const isIntern = mappedLevel.toLowerCase().includes("intern");

    try {
      const payload = await runStreamingJobSearch(
        {
          roles: nextRoles,
          locations: nextCities,
          remote_only: onlyRemote,
          min_salary: 0,
          experience_level: mappedLevel,
          experience_years: nextExpYears,
          max_eval_jobs: 21,
          excluded_keywords: isIntern ? ["unpaid"] : ["intern", "internship", "unpaid"],
          profile: updatedProfile,
        },
        () => {},
        controller.signal,
      );

      if (runId !== activeRunIdRef.current) return;

      const activeResults = payload.report.active_results ?? [];
      setRawJobs(activeResults);

      if (activeResults.length === 0) {
        setPhase(5);
        return;
      }

      await runAlumniStep(activeResults, runId);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      if (runId !== activeRunIdRef.current) return;
      setSearchError(err instanceof Error ? err.message : "Job search failed.");
    }
  };

  const scheduleAutoSearch = (
    nextRoles: string[],
    nextCities: string[],
    nextSkills: string[],
    nextExpLevel: string,
    nextExpYears: number,
    nextMissing: MissingFlags,
    baseProfile: CandidateProfile | null,
    delayMs = 500,
  ) => {
    if (reSearchTimerRef.current !== null) {
      window.clearTimeout(reSearchTimerRef.current);
      reSearchTimerRef.current = null;
    }

    const ready =
      nextRoles.length > 0 &&
      nextCities.length > 0 &&
      (!nextMissing.skills || nextSkills.length > 0) &&
      (!nextMissing.experience || Boolean(nextExpLevel) || nextExpYears > 0);

    if (!ready) {
      searchAbortRef.current?.abort();
      alumniAbortRef.current?.abort();
      setRawJobs([]);
      setAlumniMap({});
      setSearchError(null);
      setAlumniError(null);
      setPhase(2);
      return;
    }

    const runId = activeRunIdRef.current;
    reSearchTimerRef.current = window.setTimeout(() => {
      runJobSearchStep(
        nextRoles,
        nextCities,
        nextSkills,
        nextExpLevel,
        nextExpYears,
        baseProfile,
        runId,
      );
    }, delayMs);
  };

  const run = async (file: File | undefined | null) => {
    if (!file) return;
    if (!/\.pdf$/i.test(file.name)) {
      setUploadError("Only PDF resumes (.pdf) are supported.");
      return;
    }

    abortAllRequests();
    const runId = activeRunIdRef.current;
    const controller = new AbortController();
    parseAbortRef.current = controller;

    setUploadError(null);
    setSearchError(null);
    setAlumniError(null);
    setFileName(file.name);
    setLastFile(file);
    setProfile(null);
    setRoles([]);
    setCities([]);
    setSkills([]);
    setExpLevel("");
    setExpYears(0);
    setResumeSalary("");
    setMissing({ roles: false, cities: false, skills: false, experience: false, salary: false });
    setRoleDraft("");
    setCityDraft("");
    setSkillDraft("");
    setYearsDraft("");
    setPay("");
    setSaved({});
    setOpen({});
    setRawJobs([]);
    setAlumniMap({});
    setPhase(1);

    try {
      const parsed = await parseResumeFile(file, controller.signal);
      if (runId !== activeRunIdRef.current) return;

      const p = parsed.profile;
      const extRoles = cleanUnique(p.preferences?.preferred_roles);
      const extCities = cleanUnique(p.preferences?.preferred_locations);
      const extSkills = cleanUnique(p.skills);
      const extExpLevel = (p.preferences?.experience_level || "").trim();
      const extExpYears =
        typeof p.total_experience_years === "number" && p.total_experience_years > 0
          ? p.total_experience_years
          : 0;
      const extSalary = (p.preferences?.salary_expectation || "").trim();

      const nextMissing: MissingFlags = {
        roles: extRoles.length === 0,
        cities: extCities.length === 0,
        skills: extSkills.length === 0,
        experience: !extExpLevel && extExpYears <= 0,
        salary: !extSalary,
      };

      setProfile(p);
      setRoles(extRoles);
      setCities(extCities);
      setSkills(extSkills);
      setExpLevel(extExpLevel);
      setExpYears(extExpYears);
      setResumeSalary(extSalary);
      setMissing(nextMissing);
      setPhase(2);

      const hasAllExtracted =
        !nextMissing.roles &&
        !nextMissing.cities &&
        !nextMissing.skills &&
        !nextMissing.experience;

      if (hasAllExtracted) {
        await runJobSearchStep(
          extRoles,
          extCities,
          extSkills,
          extExpLevel,
          extExpYears,
          p,
          runId,
        );
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      if (runId !== activeRunIdRef.current) return;
      setUploadError(
        err instanceof Error ? err.message : "Failed to read and parse resume.",
      );
    }
  };

  const handleSampleResume = async () => {
    setUploadError(null);
    try {
      const sampleFile = await fetchSampleResumeFile();
      await run(sampleFile);
    } catch (err) {
      setUploadError(
        err instanceof Error ? err.message : "Could not load sample resume.",
      );
    }
  };

  const reset = () => {
    abortAllRequests();
    setPhase(0);
    setFileName("");
    setLastFile(null);
    setUploadError(null);
    setSearchError(null);
    setAlumniError(null);
    setRawJobs([]);
    setAlumniMap({});
  };

  const toggle = (
    setter: React.Dispatch<React.SetStateAction<Record<string, boolean>>>,
    key: string,
  ) => setter((s) => ({ ...s, [key]: !s[key] }));

  const addRoles = (raw: string) => {
    const added = parseCommaEntries(raw);
    if (!added.length) return;
    const nextRoles = cleanUnique([...roles, ...added]);
    const nextMissing = { ...missing, roles: false };
    setRoles(nextRoles);
    setMissing(nextMissing);
    setRoleDraft("");
    scheduleAutoSearch(nextRoles, cities, skills, expLevel, expYears, nextMissing, profile, 300);
  };

  const addCities = (raw: string) => {
    const added = parseCommaEntries(raw);
    if (!added.length) return;
    const nextCities = cleanUnique([...cities, ...added]);
    const nextMissing = { ...missing, cities: false };
    setCities(nextCities);
    setMissing(nextMissing);
    setCityDraft("");
    scheduleAutoSearch(roles, nextCities, skills, expLevel, expYears, nextMissing, profile, 300);
  };

  const addSkills = (raw: string) => {
    const added = parseCommaEntries(raw);
    if (!added.length) return;
    const nextSkills = cleanUnique([...skills, ...added]);
    const nextMissing = { ...missing, skills: false };
    setSkills(nextSkills);
    setMissing(nextMissing);
    setSkillDraft("");
    scheduleAutoSearch(roles, cities, nextSkills, expLevel, expYears, nextMissing, profile, 300);
  };

  const selectExperience = (level: string, yearsValue?: number) => {
    const nextLevel = level === expLevel ? "" : level;
    const nextYears = yearsValue !== undefined ? yearsValue : expYears;
    const nextMissing = {
      ...missing,
      experience: !nextLevel && nextYears <= 0,
    };
    setExpLevel(nextLevel);
    setExpYears(nextYears);
    setMissing(nextMissing);
    scheduleAutoSearch(roles, cities, skills, nextLevel, nextYears, nextMissing, profile, 300);
  };

  const commitYears = (raw: string) => {
    const n = parseInt(raw.trim(), 10);
    if (Number.isNaN(n) || n < 0) return;
    const nextLevel = !expLevel && n === 0 ? "Entry" : expLevel;
    const nextMissing = {
      ...missing,
      experience: false,
    };
    setExpLevel(nextLevel);
    setExpYears(n);
    setMissing(nextMissing);
    scheduleAutoSearch(roles, cities, skills, nextLevel, n, nextMissing, profile, 300);
  };

  const removeChip = (type: "role" | "city" | "skill" | "type", value: string) => {
    if (type === "role") {
      const nextRoles = roles.filter((r) => r !== value);
      const nextMissing = { ...missing, roles: nextRoles.length === 0 };
      setRoles(nextRoles);
      setMissing(nextMissing);
      scheduleAutoSearch(nextRoles, cities, skills, expLevel, expYears, nextMissing, profile);
    } else if (type === "city") {
      const nextCities = cities.filter((c) => c !== value);
      const nextMissing = { ...missing, cities: nextCities.length === 0 };
      setCities(nextCities);
      setMissing(nextMissing);
      scheduleAutoSearch(roles, nextCities, skills, expLevel, expYears, nextMissing, profile);
    } else if (type === "skill") {
      const nextSkills = skills.filter((s) => s !== value);
      const nextMissing = { ...missing, skills: false };
      setSkills(nextSkills);
      setMissing(nextMissing);
      scheduleAutoSearch(roles, cities, nextSkills, expLevel, expYears, nextMissing, profile);
    } else {
      if (value === resumeSalary) {
        setResumeSalary("");
        setMissing((m) => ({ ...m, salary: true }));
      } else {
        const nextMissing = { ...missing, experience: false };
        setExpLevel("");
        setExpYears(0);
        setMissing(nextMissing);
        scheduleAutoSearch(roles, cities, skills, "", 0, nextMissing, profile);
      }
    }
  };

  const chips = useMemo(() => {
    const list: Array<[type: "role" | "city" | "skill" | "type", value: string]> = [];
    for (const r of roles) list.push(["role", r]);
    for (const c of cities) list.push(["city", c]);
    if (expLevel || expYears > 0) {
      const label = [expLevel, expYears > 0 ? `${expYears} yrs exp` : ""].filter(Boolean).join(" · ");
      if (label) list.push(["type", label]);
    }
    if (resumeSalary) list.push(["type", resumeSalary]);
    for (const s of skills) list.push(["skill", s]);
    return list;
  }, [roles, cities, expLevel, expYears, resumeSalary, skills]);

  const displayedJobs = useMemo(() => {
    const filtered = rawJobs.filter((item) => {
      const fullText = `${item.job.title} ${item.job.description}`;
      if (pay) {
        const sal = extractSalaryLpaFromText(fullText);
        if (sal && !matchesPayBand(sal, pay)) return false;
      }
      return true;
    });

    if (!pay) return filtered;

    return [...filtered].sort((a, b) => {
      const salA = extractSalaryLpaFromText(`${a.job.title} ${a.job.description}`);
      const salB = extractSalaryLpaFromText(`${b.job.title} ${b.job.description}`);
      const matchA = salA && matchesPayBand(salA, pay) ? 1 : 0;
      const matchB = salB && matchesPayBand(salB, pay) ? 1 : 0;
      if (matchA !== matchB) return matchB - matchA;
      return b.score - a.score;
    });
  }, [rawJobs, pay]);

  const hasMissingInputs =
    missing.roles ||
    missing.cities ||
    missing.skills ||
    missing.experience ||
    missing.salary;

  return (
    <div className="page">
      <style>{css}</style>
      <header className="header">
        {phase > 0 && (
          <button className="btn outline" onClick={reset}>
            Upload another resume
          </button>
        )}
      </header>

      <main>
        {phase === 0 && (
          <section className="hero">
            <h1>
              Your resume in.
              <br />
              <span>Matching jobs out.</span>
            </h1>
            <p>
              Upload once. We fill your preferences, find jobs and show GCT alumni
              who work there.
            </p>
            <div
              className="drop"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                run(e.dataTransfer.files[0]);
              }}
            >
              <span className="drop-icon">
                <svg
                  aria-hidden="true"
                  width="32"
                  height="32"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="#4F46E5"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M12 16V4" />
                  <path d="M7 9l5-5 5 5" />
                  <path d="M4 16v3a1 1 0 001 1h14a1 1 0 001-1v-3" />
                </svg>
              </span>
              <strong>Drop your resume here</strong>
              <small>PDF</small>
              <label className="choose">
                Choose resume
                <input
                  type="file"
                  accept=".pdf,application/pdf"
                  onChange={(e) => {
                    run(e.target.files?.[0]);
                    e.target.value = "";
                  }}
                />
              </label>
              <button className="link underline" onClick={handleSampleResume}>
                Try with a sample resume
              </button>
            </div>
            {uploadError && (
              <div className="notice" role="alert">
                <span>{uploadError}</span>
                <button
                  className="btn outline"
                  onClick={() => setUploadError(null)}
                >
                  Retry
                </button>
              </div>
            )}
          </section>
        )}

        {phase > 0 && (
          <div className="steps" aria-live="polite">
            {STEPS.map((label, i) => {
              const done = phase === 5 || i < phase - 1;
              const now = !done && i === phase - 1;
              return (
                <div
                  key={label}
                  className={`step ${done ? "done" : now ? "now" : ""}`}
                >
                  {done ? "✓" : now ? "●" : "○"} {label}
                </div>
              );
            })}
          </div>
        )}

        {phase === 1 && uploadError && (
          <div className="notice" role="alert">
            <span>{uploadError}</span>
            <div className="row">
              {lastFile && (
                <button className="btn dark" onClick={() => run(lastFile)}>
                  Retry
                </button>
              )}
              <button className="btn outline" onClick={reset}>
                Choose another PDF
              </button>
            </div>
          </div>
        )}

        {phase >= 2 && (
          <section className="prefs">
            <div className="row between">
              <h2>Your preferences</h2>
              <span className="muted">
                {roles.length === 0 || cities.length === 0 || missing.skills || missing.experience
                  ? `Filled from ${fileName} · fill missing details to continue`
                  : `Filled from ${fileName} · tap × to remove`}
              </span>
            </div>

            {chips.length > 0 && (
              <div className="row">
                {chips.map(([type, v]) => (
                  <button
                    key={`${type}-${v}`}
                    className={`chip ${type}`}
                    aria-label={`Remove ${v}`}
                    onClick={() => removeChip(type, v)}
                  >
                    {v} ×
                  </button>
                ))}
              </div>
            )}

            {hasMissingInputs && (
              <>
                {missing.roles && (
                  <form
                    className="row salary"
                    onSubmit={(e) => {
                      e.preventDefault();
                      addRoles(roleDraft);
                    }}
                  >
                    <b>Not in your resume: preferred roles?</b>
                    <input
                      className="field-input"
                      type="text"
                      value={roleDraft}
                      placeholder="e.g. Python Developer, AI Engineer"
                      onChange={(e) => setRoleDraft(e.target.value)}
                      onBlur={() => {
                        if (roleDraft.trim()) addRoles(roleDraft);
                      }}
                    />
                    <button
                      className="pay"
                      type="submit"
                      onMouseDown={(e) => e.preventDefault()}
                    >
                      Add
                    </button>
                  </form>
                )}

                {missing.cities && (
                  <form
                    className="row salary"
                    onSubmit={(e) => {
                      e.preventDefault();
                      addCities(cityDraft);
                    }}
                  >
                    <b>Not in your resume: preferred locations?</b>
                    <input
                      className="field-input"
                      type="text"
                      value={cityDraft}
                      placeholder="e.g. Chennai, Bengaluru, Remote"
                      onChange={(e) => setCityDraft(e.target.value)}
                      onBlur={() => {
                        if (cityDraft.trim()) addCities(cityDraft);
                      }}
                    />
                    <button
                      className="pay"
                      type="submit"
                      onMouseDown={(e) => e.preventDefault()}
                    >
                      Add
                    </button>
                  </form>
                )}

                {missing.skills && (
                  <form
                    className="row salary"
                    onSubmit={(e) => {
                      e.preventDefault();
                      addSkills(skillDraft);
                    }}
                  >
                    <b>Not in your resume: key skills?</b>
                    <input
                      className="field-input"
                      type="text"
                      value={skillDraft}
                      placeholder="e.g. Python, React, SQL"
                      onChange={(e) => setSkillDraft(e.target.value)}
                      onBlur={() => {
                        if (skillDraft.trim()) addSkills(skillDraft);
                      }}
                    />
                    <button
                      className="pay"
                      type="submit"
                      onMouseDown={(e) => e.preventDefault()}
                    >
                      Add
                    </button>
                  </form>
                )}

                {missing.experience && (
                  <div className="row salary">
                    <b>Not in your resume: experience?</b>
                    {EXP_LEVELS.map((lvl) => (
                      <button
                        key={lvl}
                        type="button"
                        className={`pay ${expLevel === lvl ? "on" : ""}`}
                        aria-pressed={expLevel === lvl}
                        onClick={() => selectExperience(lvl)}
                      >
                        {lvl}
                      </button>
                    ))}
                    <input
                      className="field-input field-years"
                      type="number"
                      min={0}
                      max={40}
                      value={yearsDraft}
                      placeholder="Years"
                      onChange={(e) => setYearsDraft(e.target.value)}
                      onBlur={() => commitYears(yearsDraft)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          commitYears(yearsDraft);
                        }
                      }}
                    />
                  </div>
                )}

                {missing.salary && (
                  <div className="row salary">
                    <b>Not in your resume: expected salary?</b>
                    {PAY.map((p) => (
                      <button
                        key={p}
                        type="button"
                        className={`pay ${pay === p ? "on" : ""}`}
                        aria-pressed={pay === p}
                        onClick={() => setPay(pay === p ? "" : p)}
                      >
                        {p}
                      </button>
                    ))}
                    <span className="muted">Optional</span>
                  </div>
                )}
              </>
            )}
          </section>
        )}

        {phase >= 3 && searchError && (
          <div className="notice" role="alert">
            <span>{searchError}</span>
            <button
              className="btn dark"
              onClick={() =>
                runJobSearchStep(
                  roles,
                  cities,
                  skills,
                  expLevel,
                  expYears,
                  profile,
                  activeRunIdRef.current,
                )
              }
            >
              Retry
            </button>
          </div>
        )}

        {phase >= 4 && (
          <>
            <div className="row between results-head">
              <h2>
                {displayedJobs.length}{" "}
                {displayedJobs.length === 1 ? "job" : "jobs"} for you
              </h2>
              <span className="muted">
                {pay ? `Best match first · ${pay}` : "Best match first"}
              </span>
            </div>

            {alumniError && (
              <div className="notice" role="alert">
                <span>{alumniError}</span>
                <button
                  className="btn outline"
                  onClick={() => runAlumniStep(rawJobs, activeRunIdRef.current)}
                >
                  Retry
                </button>
              </div>
            )}

            {displayedJobs.length === 0 ? (
              <div className="notice">
                <span>
                  No jobs found matching your current preferences. Try removing a
                  filter or adjusting your salary selection.
                </span>
                {pay && (
                  <button className="btn outline" onClick={() => setPay("")}>
                    Clear salary
                  </button>
                )}
              </div>
            ) : (
              displayedJobs.map((item, idx) => {
                const job = item.job;
                const jobId = job.url || `${job.company}-${job.title}-${idx}`;
                const applyHref = job.apply_url || job.url;
                const parsedSalary = extractSalaryLpaFromText(
                  `${job.title} ${job.description}`,
                );
                const parsedExp = extractExpFromText(job.description);
                const parsedType = extractJobTypeFromText(
                  `${job.title} ${job.description}`,
                );
                const metaLine = [
                  job.company,
                  job.location,
                  parsedExp,
                  parsedSalary?.label || "",
                  parsedType,
                ]
                  .filter(Boolean)
                  .join(" · ");
                const have = item.match?.matching_skills ?? [];
                const learn = item.match?.missing_or_unverified_skills ?? [];
                const companyAlumni =
                  alumniMap[normalizeCompanyKey(job.company)]?.verified_alumni ?? [];

                return (
                  <article key={jobId} className="card">
                    <div className="card-body">
                      <div className="card-top">
                        <span
                          className="tile"
                          style={{ background: "#EEEDFF", color: "#3730A3" }}
                        >
                          {(job.company || "C")[0].toUpperCase()}
                        </span>
                        <div className="card-title">
                          <h3>{job.title}</h3>
                          <div className="muted">{metaLine}</div>
                        </div>
                        <span className="match">
                          {Math.round(item.score)}% match
                        </span>
                      </div>
                      <div className="skills">
                        {have.map((s) => (
                          <span key={s} className="have">
                            ✓ {s}
                          </span>
                        ))}
                        {learn.map((s) => (
                          <span key={s} className="learn">
                            + Learn {s}
                          </span>
                        ))}
                      </div>
                      {open[jobId] && (
                        <p className="desc">
                          {job.description ||
                            "Full job description was unavailable from the portal."}
                        </p>
                      )}
                      <div className="row actions">
                        {item.is_valid_https && applyHref ? (
                          <a
                            className="btn dark"
                            href={applyHref}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            Apply now
                          </a>
                        ) : (
                          <button
                            className="btn dark"
                            disabled
                            title={item.url_error || "Invalid application URL"}
                          >
                            Apply now
                          </button>
                        )}
                        <button
                          className="btn outline"
                          aria-pressed={!!saved[jobId]}
                          onClick={() => toggle(setSaved, jobId)}
                        >
                          {saved[jobId] ? "♥ Saved" : "♡ Save"}
                        </button>
                        <button
                          className="link"
                          aria-expanded={!!open[jobId]}
                          onClick={() => toggle(setOpen, jobId)}
                        >
                          {open[jobId] ? "Hide description" : "Job description"}
                        </button>
                      </div>
                    </div>
                    <div className="alumni">
                      <strong>
                        {phase === 4
                          ? `Finding GCT alumni at ${job.company}...`
                          : companyAlumni.length
                            ? `${companyAlumni.length} GCT alumni at ${job.company}`
                            : `No GCT alumni found at ${job.company} yet`}
                      </strong>
                      {companyAlumni.map((a, aIdx) => {
                        const linkedinUrl = getLinkedInUrl(a.profile_url);
                        const batchText = a.education?.years
                          ? `GCT batch of ${a.education.years}`
                          : a.designation || "Verified GCT alumni";
                        return (
                          <div key={`${a.full_name}-${aIdx}`} className="person">
                            <span className="avatar" aria-hidden="true">
                              {a.full_name
                                .split(/\s+/)
                                .filter(Boolean)
                                .slice(0, 2)
                                .map((w) => w[0])
                                .join("")
                                .toUpperCase()}
                            </span>
                            <div className="who">
                              <b>{a.full_name}</b>
                              <span className="muted">{batchText}</span>
                            </div>
                            {linkedinUrl && (
                              <a
                                href={linkedinUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                aria-label={`${a.full_name} on LinkedIn`}
                              >
                                LinkedIn ↗
                              </a>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </article>
                );
              })
            )}
          </>
        )}
      </main>
    </div>
  );
}

const css = `
@import url("https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap");
body{margin:0}
.page{min-height:100vh;background:#F7F7FC;color:#171B34;font-family:'Plus Jakarta Sans',system-ui,sans-serif}
.page button{font-family:inherit;cursor:pointer}
.page button:focus-visible,.choose:focus-within,.field-input:focus-visible{outline:3px solid #A5B4FC;outline-offset:2px}
.header{display:flex;justify-content:flex-end;align-items:center;max-width:960px;margin:0 auto;padding:24px}
main{max-width:960px;margin:0 auto;padding:0 24px 64px;display:flex;flex-direction:column;gap:24px}
.row{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.between{justify-content:space-between;align-items:baseline}
.muted{font-size:14px;color:#565C78}
.btn{min-height:44px;padding:0 20px;border-radius:999px;font-weight:600;font-size:13.5px;display:inline-flex;align-items:center;justify-content:center;text-decoration:none}
.btn.outline{border:1px solid #C9CBE6;background:#fff;color:#171B34}
.btn.dark{border:0;background:#171B34;color:#fff;font-weight:700;padding:0 24px}
.btn:disabled{opacity:0.5;cursor:not-allowed}
.link{min-height:44px;padding:0 12px;border:0;background:none;color:#4338CA;font-weight:600}
.underline{text-decoration:underline}

.hero{display:flex;flex-direction:column;align-items:center;text-align:center;gap:20px;padding-top:40px}
.hero h1{margin:0;font-size:52px;line-height:1.1;font-weight:800;letter-spacing:-0.03em;max-width:700px}
.hero h1 span{color:#4F46E5}
.hero p{margin:0;font-size:18px;color:#565C78;max-width:520px}
.drop{width:100%;max-width:640px;box-sizing:border-box;margin-top:8px;padding:48px 24px;background:#fff;border:2px dashed #A5A8F0;border-radius:28px;display:flex;flex-direction:column;align-items:center;gap:14px;box-shadow:0 20px 50px rgba(79,70,229,.10)}
.drop-icon{width:68px;height:68px;border-radius:22px;background:#EEEDFF;display:flex;align-items:center;justify-content:center}
.drop strong{font-size:20px}
.drop small{font-size:14px;color:#565C78}
.choose{min-height:48px;padding:0 28px;border-radius:999px;background:#4F46E5;color:#fff;font-weight:700;display:flex;align-items:center;cursor:pointer}
.choose input{position:absolute;opacity:0;width:1px;height:1px}

.steps{display:flex;flex-wrap:wrap;gap:10px}
.step{flex:1 1 180px;padding:14px 16px;border-radius:16px;background:#ECEDF5;color:#565C78;font-weight:700;font-size:14px}
.step.now{background:#4F46E5;color:#fff}
.step.done{background:#EEEDFF;color:#3730A3}

.prefs{background:#fff;border:1px solid #E6E7F2;border-radius:24px;padding:24px;display:flex;flex-direction:column;gap:14px}
.prefs h2{margin:0;font-size:18px}
.chip{min-height:44px;padding:0 16px;border-radius:999px;border:0;font-weight:600;font-size:14px}
.chip.role{background:#EEEDFF;color:#3730A3}
.chip.city{background:#EEEDFF;color:#3730A3}
.chip.type{background:#ECEDF5;color:#2E3352}
.chip.skill{background:#EEEDFF;color:#3730A3}
.salary{border-top:1px solid #EEEFF6;padding-top:14px}
.salary b{font-size:14px;font-weight:600;margin-right:4px}
.salary .muted{font-size:13px}
.pay{min-height:44px;padding:0 16px;border-radius:999px;border:1px solid #C9CBE6;background:#fff;color:#171B34;font-weight:600;font-size:14px}
.pay.on{background:#4F46E5;color:#fff}
.field-input{min-height:44px;padding:0 16px;border-radius:999px;border:1px solid #C9CBE6;background:#fff;color:#171B34;font-family:inherit;font-size:14px;min-width:220px;box-sizing:border-box}
.field-years{min-width:96px;width:96px}
.notice{width:100%;max-width:960px;box-sizing:border-box;background:#fff;border:1px solid #E6E7F2;border-radius:24px;padding:18px 24px;display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;font-size:14px;color:#171B34}

.results-head{margin-top:8px}
.results-head h2{margin:0;font-size:26px;font-weight:800}
.card{background:#fff;border:1px solid #E6E7F2;border-radius:24px;overflow:hidden;box-shadow:0 8px 24px rgba(23,27,52,.05)}
.card-body{padding:24px;display:flex;flex-direction:column;gap:16px}
.card-top{display:flex;flex-wrap:wrap;gap:16px;align-items:center}
.tile{width:52px;height:52px;border-radius:16px;display:flex;align-items:center;justify-content:center;font-size:22px;font-weight:800}
.card-title{flex:1 1 240px}
.card-title h3{margin:0;font-size:20px}
.card-title .muted{margin-top:4px}
.match{padding:8px 14px;border-radius:999px;background:#EEEDFF;color:#3730A3;font-weight:800;font-size:14px}
.skills{display:flex;flex-wrap:wrap;gap:8px;font-size:13px;font-weight:600}
.skills span{padding:6px 12px;border-radius:10px}
.have{background:#EEEDFF;color:#3730A3}
.learn{background:#fff;color:#565C78;border:1px dashed #C9CBE6}
.desc{margin:0;font-size:14px;line-height:1.6;color:#3D4363}
.actions{gap:10px}
.alumni{border-top:1px solid #E6E7F2;padding:16px 24px;display:flex;flex-direction:column}
.alumni>strong{font-size:14px;padding-bottom:6px}
.person{display:flex;align-items:center;gap:12px;padding:8px 0;border-top:1px solid #EEEFF6}
.avatar{width:36px;height:36px;border-radius:50%;background:#EEEDFF;color:#3730A3;display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:700}
.who{flex:1;display:flex;flex-direction:column}
.who b{font-size:14px}
.who .muted{font-size:13px}
.person a{min-height:44px;display:flex;align-items:center;font-size:14px;font-weight:600;color:#4338CA}
`;
