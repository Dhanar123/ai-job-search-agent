import { type CSSProperties, useEffect, useMemo, useRef, useState } from "react";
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

type ViewState = "upload" | "reading" | "review" | "searching" | "results";
type RequiredKey = "roles" | "cities" | "skills" | "experience";
type AlumniStatus = "idle" | "loading" | "done" | "error" | "cancelled";

interface PrefLists {
  roles: string[];
  cities: string[];
  skills: string[];
}

interface ParsedSalaryLpa {
  minLpa: number;
  maxLpa: number;
  label: string;
}

const REQUIRED: ReadonlyArray<[key: "roles" | "cities" | "skills", label: string]> = [
  ["roles", "role"],
  ["cities", "location"],
  ["skills", "skill"],
];
const PAY = ["₹4–7 LPA", "₹7–12 LPA", "₹12+ LPA"] as const;
const EXP_LEVELS = ["Entry", "Mid", "Senior", "Lead"] as const;

type PayBand = (typeof PAY)[number] | "";

const LINES: ReadonlyArray<[string, string]> = [
  ["Knocking on company doors…", "Looking around for openings that suit you."],
  ["Keeping the good ones…", "Setting aside roles that are not your fit."],
  ["Matching them to your skills…", "Each dot is a job you can open below."],
];

const CODE: ReadonlyArray<[string, string, ReadonlyArray<string>, number]> = [
  ["Python", "print([1, 2, 3][::-1])", ["[3, 2, 1]", "[1, 2, 3]", "3", "Error"], 0],
  ["Python", "print(len(set([1, 1, 2, 3, 3])))", ["5", "3", "2", "Error"], 1],
  ["Python", "a = [1]\nb = a\nb.append(2)\nprint(a)", ["[1]", "[2]", "[1, 2]", "Error"], 2],
  ["Python", "print(10 // 3, 10 % 3)", ["3.33 1", "3 1", "3 3", "1 3"], 1],
  ["Python", 'print("5" * 3)', ["15", "Error", "5 5 5", "555"], 3],
  ["Python", "print(bool([]))", ["False", "True", "[]", "Error"], 0],
  ["JavaScript", "console.log(typeof null)", ['"null"', '"undefined"', '"object"', '"number"'], 2],
  ["Python", "print(list(range(2, 10, 3)))", ["[2, 5, 8]", "[2, 4, 6, 8]", "[3, 6, 9]", "[2, 5]"], 0],
  ["Python", "print(2 ** 3 ** 2)", ["64", "512", "12", "Error"], 1],
  ["Python", 'print("abc".upper()[1])', ["b", "A", "B", "Error"], 2],
  ["Python", "print(sum(range(5)))", ["15", "5", "4", "10"], 3],
  ["JavaScript", 'console.log(1 + "2")', ['"12"', "3", "NaN", "Error"], 0],
];

const BASE_DOTS: ReadonlyArray<[number, number]> = [
  [60, 55],
  [180, 72],
  [190, 170],
  [62, 176],
  [118, 34],
  [34, 112],
  [212, 118],
  [122, 208],
  [156, 46],
];

function getDotCoords(index: number): [number, number] {
  if (index < BASE_DOTS.length) return BASE_DOTS[index];
  const extraIdx = index - BASE_DOTS.length + 1;
  const angle = extraIdx * 2.399963229728653; // golden angle
  const radius = 48 + ((extraIdx * 19) % 58);
  const x = Math.round(123 + Math.cos(angle) * radius);
  const y = Math.round(123 + Math.sin(angle) * radius);
  return [x, y];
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

function getJobKey(item: ValidatedJobResult): string {
  return (
    item.job.url ||
    item.job.apply_url ||
    `${item.job.company}::${item.job.title}::${item.job.location}`
  );
}

function appendUniqueJobs(
  existing: ValidatedJobResult[],
  incoming: ValidatedJobResult[],
): ValidatedJobResult[] {
  if (!incoming.length) return existing;
  const seen = new Set(existing.map(getJobKey));
  const additions: ValidatedJobResult[] = [];
  for (const item of incoming) {
    const key = getJobKey(item);
    if (!seen.has(key)) {
      seen.add(key);
      additions.push(item);
    }
  }
  return additions.length ? [...existing, ...additions] : existing;
}

function getMissingList(
  p: PrefLists,
  expLvl: string,
  expYrs: number,
  requireExperience: boolean,
): Array<[RequiredKey, string]> {
  const list: Array<[RequiredKey, string]> = [];
  for (const [key, label] of REQUIRED) {
    if (p[key].length === 0) list.push([key, label]);
  }
  if (requireExperience && !expLvl.trim() && expYrs <= 0) {
    list.push(["experience", "experience"]);
  }
  return list;
}

export default function App() {
  const [view, setView] = useState<ViewState>("upload");
  const [lastFile, setLastFile] = useState<File | null>(null);
  const [profile, setProfile] = useState<CandidateProfile | null>(null);

  const [prefs, setPrefs] = useState<PrefLists>({ roles: [], cities: [], skills: [] });
  const [expLevel, setExpLevel] = useState("");
  const [expYears, setExpYears] = useState(0);
  const [requireExp, setRequireExp] = useState(false);
  const [pay, setPay] = useState<PayBand>("");

  // Draft values used while editing preferences on results screen
  const [editing, setEditing] = useState(false);
  const [draftPrefs, setDraftPrefs] = useState<PrefLists>({
    roles: [],
    cities: [],
    skills: [],
  });
  const [draftExpLevel, setDraftExpLevel] = useState("");
  const [draftExpYears, setDraftExpYears] = useState(0);
  const [draftPay, setDraftPay] = useState<PayBand>("");

  const [jobs, setJobs] = useState<ValidatedJobResult[]>([]);
  const [stage, setStage] = useState(0);
  const [sorted, setSorted] = useState(false);
  const [notify, setNotify] = useState(false);
  const [notice, setNotice] = useState("");
  const [retryKind, setRetryKind] = useState<"upload" | "search" | "alumni" | null>(
    null,
  );
  const [dragging, setDragging] = useState(false);

  const [alumniMap, setAlumniMap] = useState<Record<string, CompanyAlumniResult>>({});
  const [alumniStatus, setAlumniStatus] = useState<AlumniStatus>("idle");

  const wantsNotify = useRef(false);
  const parseAbortRef = useRef<AbortController | null>(null);
  const searchAbortRef = useRef<AbortController | null>(null);
  const alumniAbortRef = useRef<AbortController | null>(null);
  const activeRunIdRef = useRef(0);
  const jobsRef = useRef<ValidatedJobResult[]>([]);

  useEffect(() => {
    jobsRef.current = jobs;
  }, [jobs]);

  const stopRequests = () => {
    activeRunIdRef.current += 1;
    parseAbortRef.current?.abort();
    searchAbortRef.current?.abort();
    alumniAbortRef.current?.abort();
    parseAbortRef.current = null;
    searchAbortRef.current = null;
    alumniAbortRef.current = null;
  };

  useEffect(() => stopRequests, []);

  const missing = useMemo(
    () => getMissingList(prefs, expLevel, expYears, requireExp),
    [prefs, expLevel, expYears, requireExp],
  );
  const draftMissing = useMemo(
    () => getMissingList(draftPrefs, draftExpLevel, draftExpYears, true),
    [draftPrefs, draftExpLevel, draftExpYears],
  );

  const runAlumniStep = async (
    jobsToCheck: ValidatedJobResult[],
    runId: number,
  ) => {
    if (!jobsToCheck.length) {
      setAlumniStatus("done");
      return;
    }

    alumniAbortRef.current?.abort();
    const controller = new AbortController();
    alumniAbortRef.current = controller;
    setAlumniStatus("loading");

    try {
      const report = await searchVerifiedAlumni(
        jobsToCheck,
        null,
        controller.signal,
      );
      if (runId !== activeRunIdRef.current) return;
      setAlumniMap(buildAlumniLookup(report.company_results));

      const failed = report.company_results.find((c) => c.status === "search_failed");
      if (failed && report.total_verified === 0) {
        setAlumniStatus("error");
        setNotice(failed.message || "Could not verify GCT alumni.");
        setRetryKind("alumni");
      } else {
        setAlumniStatus("done");
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      if (runId !== activeRunIdRef.current) return;
      setAlumniStatus("error");
      setNotice(
        err instanceof Error ? err.message : "Could not check GCT alumni.",
      );
      setRetryKind("alumni");
    }
  };

  const search = async (
    nextPrefs: PrefLists = prefs,
    nextExpLevel: string = expLevel,
    nextExpYears: number = expYears,
    nextPay: PayBand = pay,
  ) => {
    searchAbortRef.current?.abort();
    alumniAbortRef.current?.abort();
    activeRunIdRef.current += 1;
    const runId = activeRunIdRef.current;

    const controller = new AbortController();
    searchAbortRef.current = controller;

    setPrefs(nextPrefs);
    setExpLevel(nextExpLevel);
    setExpYears(nextExpYears);
    setPay(nextPay);
    setView("searching");
    setEditing(false);
    setNotice("");
    setRetryKind(null);
    setJobs([]);
    jobsRef.current = [];
    setStage(0);
    setSorted(false);
    setAlumniMap({});
    setAlumniStatus("idle");

    const mappedLevel = mapExperienceLevel(nextExpLevel);
    const updatedProfile: CandidateProfile | null = profile
      ? {
          ...profile,
          skills: nextPrefs.skills,
          total_experience_years: nextExpYears,
          preferences: {
            ...profile.preferences,
            preferred_roles: nextPrefs.roles,
            preferred_locations: nextPrefs.cities,
            experience_level: mappedLevel === "Any" ? "" : mappedLevel,
          },
        }
      : null;

    const onlyRemote =
      nextPrefs.cities.length === 1 &&
      nextPrefs.cities[0].trim().toLowerCase() === "remote";
    const isIntern = mappedLevel.toLowerCase().includes("intern");

    try {
      const payload = await runStreamingJobSearch(
        {
          roles: nextPrefs.roles,
          locations: nextPrefs.cities,
          remote_only: onlyRemote,
          min_salary: 0,
          experience_level: mappedLevel,
          experience_years: nextExpYears,
          max_eval_jobs: 21,
          excluded_keywords: isIntern
            ? ["unpaid"]
            : ["intern", "internship", "unpaid"],
          profile: updatedProfile,
        },
        (ev) => {
          if (runId !== activeRunIdRef.current) return;
          if (ev.step <= 1) setStage(0);
          else if (ev.step <= 3) setStage(1);
          else setStage(2);

          if (ev.partial_results && ev.partial_results.length > 0) {
            setJobs((prev) => {
              const next = appendUniqueJobs(prev, ev.partial_results ?? []);
              jobsRef.current = next;
              return next;
            });
          }
        },
        controller.signal,
      );

      if (runId !== activeRunIdRef.current) return;

      const finalActive = payload.report.active_results ?? [];
      const mergedJobs = appendUniqueJobs(jobsRef.current, finalActive);
      jobsRef.current = mergedJobs;
      setJobs(mergedJobs);
      setView("results");

      if (
        wantsNotify.current &&
        "Notification" in window &&
        Notification.permission === "granted"
      ) {
        new Notification("Your jobs are ready");
      }

      if (mergedJobs.length > 0) {
        void runAlumniStep(mergedJobs, runId);
      } else {
        setAlumniStatus("done");
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      if (runId !== activeRunIdRef.current) return;
      setNotice(err instanceof Error ? err.message : "Job search failed.");
      setRetryKind("search");
      setView("results");
    }
  };

  const upload = async (file: File | undefined | null) => {
    if (!file) return;
    if (!/\.pdf$/i.test(file.name)) {
      setNotice("Only PDF resumes are supported.");
      setRetryKind(null);
      return;
    }

    stopRequests();
    const runId = activeRunIdRef.current;
    const controller = new AbortController();
    parseAbortRef.current = controller;

    setLastFile(file);
    setNotice("");
    setRetryKind(null);
    setProfile(null);
    setPrefs({ roles: [], cities: [], skills: [] });
    setExpLevel("");
    setExpYears(0);
    setRequireExp(false);
    setPay("");
    setEditing(false);
    setJobs([]);
    jobsRef.current = [];
    setSorted(false);
    setAlumniMap({});
    setAlumniStatus("idle");
    setView("reading");

    try {
      const parsed = await parseResumeFile(file, controller.signal);
      if (runId !== activeRunIdRef.current) return;

      const p = parsed.profile;
      const extPrefs: PrefLists = {
        roles: cleanUnique(p.preferences?.preferred_roles),
        cities: cleanUnique(p.preferences?.preferred_locations),
        skills: cleanUnique(p.skills),
      };
      const extExpLevel = (p.preferences?.experience_level || "").trim();
      const extExpYears =
        typeof p.total_experience_years === "number" && p.total_experience_years > 0
          ? p.total_experience_years
          : 0;
      const needsExp = !extExpLevel && extExpYears <= 0;

      setProfile(p);
      setPrefs(extPrefs);
      setExpLevel(extExpLevel);
      setExpYears(extExpYears);
      setRequireExp(needsExp);

      const missingNow = getMissingList(extPrefs, extExpLevel, extExpYears, needsExp);
      if (missingNow.length === 0) {
        await search(extPrefs, extExpLevel, extExpYears, "");
      } else {
        setView("review");
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      if (runId !== activeRunIdRef.current) return;
      setNotice(err instanceof Error ? err.message : "Failed to read resume.");
      setRetryKind("upload");
      setView("upload");
    }
  };

  const handleSampleResume = async () => {
    setNotice("");
    setRetryKind(null);
    try {
      const sampleFile = await fetchSampleResumeFile();
      await upload(sampleFile);
    } catch (err) {
      setNotice(
        err instanceof Error ? err.message : "Could not load sample resume.",
      );
      setRetryKind(null);
    }
  };

  const changeFirstRunPrefs = (
    next: PrefLists,
    nextExpLevel: string,
    nextExpYears: number,
  ) => {
    const nextRequireExp =
      requireExp || (!nextExpLevel.trim() && nextExpYears <= 0);
    if (nextRequireExp !== requireExp) {
      setRequireExp(nextRequireExp);
    }
    setPrefs(next);
    setExpLevel(nextExpLevel);
    setExpYears(nextExpYears);

    if (view === "review" && !editing) {
      const remaining = getMissingList(
        next,
        nextExpLevel,
        nextExpYears,
        nextRequireExp,
      );
      if (remaining.length === 0) {
        void search(next, nextExpLevel, nextExpYears, pay);
      }
    }
  };

  const openEditing = () => {
    setDraftPrefs({
      roles: [...prefs.roles],
      cities: [...prefs.cities],
      skills: [...prefs.skills],
    });
    setDraftExpLevel(expLevel);
    setDraftExpYears(expYears);
    setDraftPay(pay);
    setEditing(true);
  };

  const askNotify = async () => {
    if (notify) {
      setNotify(false);
      wantsNotify.current = false;
      return;
    }
    if (!("Notification" in window)) {
      setNotice("This browser does not support notifications.");
      setRetryKind(null);
      return;
    }
    const answer = await Notification.requestPermission();
    if (answer !== "granted") {
      setNotice("Notifications are blocked in your browser.");
      setRetryKind(null);
      return;
    }
    setNotify(true);
    wantsNotify.current = true;
  };

  const cancel = () => {
    activeRunIdRef.current += 1;
    searchAbortRef.current?.abort();
    alumniAbortRef.current?.abort();
    searchAbortRef.current = null;
    alumniAbortRef.current = null;
    setAlumniStatus(jobsRef.current.length > 0 ? "cancelled" : "idle");
    setView("results");
  };

  const reset = () => {
    stopRequests();
    setView("upload");
    setLastFile(null);
    setProfile(null);
    setPrefs({ roles: [], cities: [], skills: [] });
    setExpLevel("");
    setExpYears(0);
    setRequireExp(false);
    setPay("");
    setJobs([]);
    jobsRef.current = [];
    setEditing(false);
    setSorted(false);
    setNotice("");
    setRetryKind(null);
    setAlumniMap({});
    setAlumniStatus("idle");
  };

  const handleRetry = () => {
    if (retryKind === "upload" && lastFile) {
      void upload(lastFile);
    } else if (retryKind === "search") {
      void search(prefs, expLevel, expYears, pay);
    } else if (retryKind === "alumni") {
      setNotice("");
      setRetryKind(null);
      void runAlumniStep(jobsRef.current, activeRunIdRef.current);
    }
  };

  const filteredJobs = useMemo(() => {
    if (!pay) return jobs;
    return jobs.filter((item) => {
      const sal = extractSalaryLpaFromText(`${item.job.title} ${item.job.description}`);
      if (sal && !matchesPayBand(sal, pay)) return false;
      return true;
    });
  }, [jobs, pay]);

  const shown = useMemo(() => {
    if (!sorted) return filteredJobs;
    return [...filteredJobs].sort((a, b) => b.score - a.score);
  }, [filteredJobs, sorted]);

  const showPrefs = view === "review" || (view === "results" && editing);
  const activePrefs = editing ? draftPrefs : prefs;
  const activeExpLevel = editing ? draftExpLevel : expLevel;
  const activeExpYears = editing ? draftExpYears : expYears;
  const activePay = editing ? draftPay : pay;
  const activeMissing = editing ? draftMissing : missing;

  const summaryExp = [expLevel, expYears > 0 ? `${expYears} yrs` : ""]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="page">
      <style>{css}</style>
      <header>
        {view !== "upload" && (
          <button className="btn outline" onClick={reset}>
            Upload another resume
          </button>
        )}
      </header>

      <main>
        {notice && (
          <div className="box row between" role="alert">
            <span>{notice}</span>
            <div className="row">
              {retryKind && (
                <button className="btn dark" onClick={handleRetry}>
                  Retry
                </button>
              )}
              <button
                className="btn outline"
                onClick={() => {
                  setNotice("");
                  setRetryKind(null);
                }}
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        {view === "upload" && (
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
              className={`drop ${dragging ? "over" : ""}`}
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                void upload(e.dataTransfer.files[0]);
              }}
            >
              <strong>Drop your resume here</strong>
              <span className="muted">PDF</span>
              <label className="btn primary">
                Choose resume
                <input
                  type="file"
                  accept=".pdf,application/pdf"
                  onChange={(e) => {
                    void upload(e.target.files?.[0]);
                    e.target.value = "";
                  }}
                />
              </label>
              <button className="link" onClick={handleSampleResume}>
                Try with a sample resume
              </button>
            </div>
          </section>
        )}

        {view === "reading" && (
          <div className="box" aria-live="polite">
            Reading your resume…
          </div>
        )}

        {view === "results" && !editing && (
          <div className="row between">
            <span className="muted">
              {[...prefs.roles, ...prefs.cities, summaryExp, pay]
                .filter(Boolean)
                .join(" · ")}
            </span>
            <button className="btn outline" onClick={openEditing}>
              Edit preferences
            </button>
          </div>
        )}

        {showPrefs && (
          <Preferences
            prefs={activePrefs}
            expLevel={activeExpLevel}
            expYears={activeExpYears}
            pay={activePay}
            focusKey={activeMissing[0]?.[0]}
            message={
              activeMissing.length
                ? `Add your ${activeMissing[0][1]} to continue`
                : "Your preferences"
            }
            onChange={(next, nextLvl, nextYrs) => {
              if (editing) {
                setDraftPrefs(next);
                setDraftExpLevel(nextLvl);
                setDraftExpYears(nextYrs);
              } else {
                changeFirstRunPrefs(next, nextLvl, nextYrs);
              }
            }}
            onPayChange={(nextPay) => {
              if (editing) {
                setDraftPay(nextPay);
              } else {
                setPay(nextPay);
              }
            }}
            onUpdate={
              editing
                ? () => void search(draftPrefs, draftExpLevel, draftExpYears, draftPay)
                : null
            }
            canUpdate={activeMissing.length === 0}
          />
        )}

        {view === "searching" && (
          <>
            <Radar
              stage={stage}
              count={shown.length}
              notify={notify}
              onNotify={askNotify}
              onCancel={cancel}
            />
            <GrowYourTitan />
          </>
        )}

        {(view === "searching" || view === "results") && (
          <>
            <div className="row between">
              <h2>
                {shown.length} {shown.length === 1 ? "job" : "jobs"}{" "}
                {view === "searching" ? "ready so far" : "for you"}
              </h2>
              {shown.length > 1 && !sorted && (
                <button className="link" onClick={() => setSorted(true)}>
                  Sort by best match
                </button>
              )}
            </div>
            {view === "results" && shown.length === 0 && (
              <div className="box row between">
                <span>
                  {pay && jobs.length > 0
                    ? `No jobs match ${pay}. Edit your preferences or clear the salary filter.`
                    : "No jobs yet. Edit your preferences and search again."}
                </span>
                {pay && jobs.length > 0 && (
                  <button className="btn outline" onClick={() => setPay("")}>
                    Clear salary
                  </button>
                )}
              </div>
            )}
            {shown.map((item) => {
              const companyEntry = alumniMap[normalizeCompanyKey(item.job.company)];
              return (
                <JobCard
                  key={getJobKey(item)}
                  item={item}
                  alumniStatus={view === "searching" ? "loading" : alumniStatus}
                  companyAlumni={companyEntry?.verified_alumni ?? []}
                  companySearchFailed={companyEntry?.status === "search_failed"}
                />
              );
            })}
          </>
        )}
      </main>
    </div>
  );
}

interface PreferencesProps {
  prefs: PrefLists;
  expLevel: string;
  expYears: number;
  pay: PayBand;
  focusKey?: RequiredKey;
  message: string;
  onChange: (next: PrefLists, nextExpLevel: string, nextExpYears: number) => void;
  onPayChange: (nextPay: PayBand) => void;
  onUpdate: (() => void) | null;
  canUpdate: boolean;
}

function Preferences({
  prefs,
  expLevel,
  expYears,
  pay,
  focusKey,
  message,
  onChange,
  onPayChange,
  onUpdate,
  canUpdate,
}: PreferencesProps) {
  const [editingExp, setEditingExp] = useState(false);
  const [yearsDraft, setYearsDraft] = useState(expYears > 0 ? String(expYears) : "");
  const expInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setYearsDraft(expYears > 0 ? String(expYears) : "");
  }, [expYears]);

  useEffect(() => {
    if (focusKey === "experience") {
      expInputRef.current?.focus();
    }
  }, [focusKey]);

  const hasExp = Boolean(expLevel.trim()) || expYears > 0;
  const showExpEditor = editingExp || focusKey === "experience" || !hasExp;

  const commitYears = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseInt(yearsDraft.trim(), 10);
    if (Number.isNaN(parsed) || parsed < 0) return;
    const nextLvl = !expLevel && parsed === 0 ? "Entry" : expLevel;
    setEditingExp(false);
    onChange(prefs, nextLvl, parsed);
  };

  return (
    <section className="box col">
      <h2>{message}</h2>
      {REQUIRED.map(([key, label]) => (
        <ChipRow
          key={key}
          label={label}
          values={prefs[key]}
          focus={focusKey === key}
          onChange={(values) => onChange({ ...prefs, [key]: values }, expLevel, expYears)}
        />
      ))}

      <div className="row">
        {hasExp && !editingExp && (
          <button
            className="chip"
            aria-label="Remove experience"
            onClick={() => {
              setEditingExp(true);
              onChange(prefs, "", 0);
            }}
          >
            {[expLevel, expYears > 0 ? `${expYears} yrs` : ""]
              .filter(Boolean)
              .join(" · ")}{" "}
            ×
          </button>
        )}
        {showExpEditor && (
          <div className="row">
            {EXP_LEVELS.map((lvl) => (
              <button
                key={lvl}
                type="button"
                className={`btn ${expLevel === lvl ? "primary" : "outline"}`}
                aria-pressed={expLevel === lvl}
                onClick={() => {
                  const nextLvl = expLevel === lvl ? "" : lvl;
                  setEditingExp(false);
                  onChange(prefs, nextLvl, expYears);
                }}
              >
                {lvl}
              </button>
            ))}
            <form className="row" onSubmit={commitYears}>
              <input
                ref={expInputRef}
                className="field field-years"
                type="number"
                min={0}
                max={40}
                value={yearsDraft}
                aria-label="Add experience years"
                placeholder="Years"
                onChange={(e) => setYearsDraft(e.target.value)}
              />
              <button className="btn outline" type="submit">
                Add
              </button>
            </form>
          </div>
        )}
      </div>

      <div className="row">
        <b>Expected salary (optional)</b>
        {PAY.map((p) => (
          <button
            key={p}
            type="button"
            className={`btn ${pay === p ? "primary" : "outline"}`}
            aria-pressed={pay === p}
            onClick={() => onPayChange(pay === p ? "" : p)}
          >
            {p}
          </button>
        ))}
      </div>
      {onUpdate && (
        <button
          className="btn dark start"
          disabled={!canUpdate}
          onClick={onUpdate}
        >
          Update search
        </button>
      )}
    </section>
  );
}

interface ChipRowProps {
  label: string;
  values: string[];
  focus: boolean;
  onChange: (values: string[]) => void;
}

function ChipRow({ label, values, focus, onChange }: ChipRowProps) {
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (adding || focus) {
      inputRef.current?.focus();
    }
  }, [adding, focus]);

  const add = (e: React.FormEvent) => {
    e.preventDefault();
    const parts = draft
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length) {
      const next = [...values];
      for (const value of parts) {
        if (!next.some((v) => v.toLowerCase() === value.toLowerCase())) {
          next.push(value);
        }
      }
      onChange(next);
    }
    setDraft("");
    setAdding(false);
  };

  return (
    <div className="row">
      {values.map((v) => (
        <button
          key={v}
          className="chip"
          aria-label={`Remove ${v}`}
          onClick={() => onChange(values.filter((x) => x !== v))}
        >
          {v} ×
        </button>
      ))}
      {adding || focus ? (
        <form className="row" onSubmit={add}>
          <input
            ref={inputRef}
            className="field"
            value={draft}
            aria-label={`Add ${label}`}
            placeholder={`Add ${label}`}
            onChange={(e) => setDraft(e.target.value)}
          />
          <button className="btn outline" type="submit">
            Add
          </button>
        </form>
      ) : (
        <button className="btn outline" onClick={() => setAdding(true)}>
          + Add {label}
        </button>
      )}
    </div>
  );
}

interface RadarProps {
  stage: number;
  count: number;
  notify: boolean;
  onNotify: () => void;
  onCancel: () => void;
}

function Radar({ stage, count, notify, onNotify, onCancel }: RadarProps) {
  const dots = useMemo(
    () => Array.from({ length: count }, (_, idx) => getDotCoords(idx)),
    [count],
  );

  return (
    <section className="box radar-box">
      <div
        className="radar"
        role="img"
        aria-label={`Job radar showing ${count} jobs found`}
      >
        <div className="ring outer" />
        <div className="ring inner" />
        <div className="sweep" />
        {dots.map(([x, y], idx) => (
          <span
            key={`${idx}-${x}-${y}`}
            className="dot"
            style={{ left: x, top: y }}
          />
        ))}
        <span className="you">You</span>
      </div>
      <div className="radar-text">
        <small>YOUR JOB RADAR</small>
        <h1 aria-live="polite">{LINES[stage][0]}</h1>
        <p className="muted">{LINES[stage][1]}</p>
        <div className="row">
          <button className="btn dark" aria-pressed={notify} onClick={onNotify}>
            {notify ? "✓ We will notify you" : "Notify me when ready"}
          </button>
          <button className="btn outline" onClick={onCancel}>
            Cancel search
          </button>
        </div>
      </div>
    </section>
  );
}

const FORMS = [
  "Spark",
  "Spark",
  "Frame",
  "Frame",
  "Armoured",
  "Armoured",
  "Armoured",
  "Winged",
  "Winged",
  "Winged",
  "TITAN",
] as const;

const SPARKS: ReadonlyArray<[number, number]> = [
  [0, -110],
  [78, -78],
  [110, 0],
  [78, 78],
  [0, 110],
  [-78, 78],
  [-110, 0],
  [-78, -78],
];

function Titan({
  score,
  result,
  turn,
}: {
  score: number;
  result: number;
  turn: number;
}) {
  const [eyes, setEyes] = useState<[number, number]>([0, 0]);
  const sad = result < 0;
  const part = (level: number, from: string): CSSProperties => ({
    transformOrigin: "120px 140px",
    transition: "all .6s cubic-bezier(.34,1.56,.64,1)",
    opacity: score >= level ? 1 : 0,
    transform: score >= level ? "none" : from,
  });
  const look = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setEyes([
      Math.round(((e.clientX - r.left - r.width / 2) / r.width) * 10),
      Math.round(((e.clientY - r.top - r.height / 3) / r.height) * 6),
    ]);
  };
  return (
    <div className="titan" onPointerMove={look}>
      <div key={turn} className={sad ? "shake" : ""}>
        <svg
          width="260"
          height="300"
          viewBox="-10 -10 260 290"
          role="img"
          aria-label={`Code Titan robot, ${score} of 10 parts built`}
        >
          <ellipse cx="120" cy="262" rx={30 + score * 6} ry="8" fill="#4F46E5" opacity="0.5" />
          <g className="float">
            <g style={part(9, "translateY(-30px)")}>
              <ellipse cx="120" cy="30" rx="44" ry="9" fill="none" stroke="#EEEDFF" strokeWidth="3" />
            </g>
            <g style={part(8, "scale(0.2)")}>
              <path d="M92 112 L4 44 L30 112 L2 118 L42 148 L20 172 L90 150 Z" fill="#4F46E5" opacity="0.45" stroke="#A5B4FC" strokeWidth="2" strokeLinejoin="round" />
              <g transform="matrix(-1 0 0 1 240 0)">
                <path d="M92 112 L4 44 L30 112 L2 118 L42 148 L20 172 L90 150 Z" fill="#4F46E5" opacity="0.45" stroke="#A5B4FC" strokeWidth="2" strokeLinejoin="round" />
              </g>
            </g>
            <g style={part(7, "scale(0.2)")}>
              <path d="M94 116 L30 76 L52 124 L32 136 L94 146 Z" fill="#4F46E5" stroke="#A5B4FC" strokeWidth="2" strokeLinejoin="round" />
              <g transform="matrix(-1 0 0 1 240 0)">
                <path d="M94 116 L30 76 L52 124 L32 136 L94 146 Z" fill="#4F46E5" stroke="#A5B4FC" strokeWidth="2" strokeLinejoin="round" />
              </g>
            </g>
            <g style={part(4, "translateY(46px)")}>
              <path d="M100 178 L116 178 L112 220 L94 220 Z" fill="#A5B4FC" />
              <g transform="matrix(-1 0 0 1 240 0)">
                <path d="M100 178 L116 178 L112 220 L94 220 Z" fill="#A5B4FC" />
              </g>
            </g>
            <g style={part(5, "translateY(40px)")}>
              <path d="M92 216 L114 216 L118 252 L78 252 L82 236 Z" fill="#4F46E5" stroke="#A5B4FC" strokeWidth="2" strokeLinejoin="round" />
              <rect x="88" y="238" width="22" height="4" rx="2" fill="#EEEDFF" />
              <g transform="matrix(-1 0 0 1 240 0)">
                <path d="M92 216 L114 216 L118 252 L78 252 L82 236 Z" fill="#4F46E5" stroke="#A5B4FC" strokeWidth="2" strokeLinejoin="round" />
                <rect x="88" y="238" width="22" height="4" rx="2" fill="#EEEDFF" />
              </g>
            </g>
            <g style={part(2, "scale(0.3)")}>
              <path d="M84 108 L156 108 L146 164 L134 182 L106 182 L94 164 Z" fill="#4F46E5" stroke="#A5B4FC" strokeWidth="2" strokeLinejoin="round" />
              <path d="M96 164 L144 164" stroke="#A5B4FC" strokeWidth="3" />
            </g>
            <g className="core">
              <circle cx="120" cy="136" r="20" fill="#4F46E5" opacity="0.35" />
              <circle cx="120" cy="136" r="11" fill="#EEEDFF" />
            </g>
            <g style={part(3, "scale(1.5)")}>
              <path d="M84 118 L62 144 L60 176" fill="none" stroke="#A5B4FC" strokeWidth="13" strokeLinecap="round" strokeLinejoin="round" />
              <rect x="48" y="170" width="24" height="26" rx="8" fill="#4F46E5" stroke="#A5B4FC" strokeWidth="2" />
              <g transform="matrix(-1 0 0 1 240 0)">
                <path d="M84 118 L62 144 L60 176" fill="none" stroke="#A5B4FC" strokeWidth="13" strokeLinecap="round" strokeLinejoin="round" />
                <rect x="48" y="170" width="24" height="26" rx="8" fill="#4F46E5" stroke="#A5B4FC" strokeWidth="2" />
              </g>
            </g>
            <g style={part(6, "translateY(-44px)")}>
              <path d="M92 102 L64 96 L54 126 L86 132 Z" fill="#EEEDFF" />
              <path d="M64 96 L52 76 L78 99 Z" fill="#A5B4FC" />
              <g transform="matrix(-1 0 0 1 240 0)">
                <path d="M92 102 L64 96 L54 126 L86 132 Z" fill="#EEEDFF" />
                <path d="M64 96 L52 76 L78 99 Z" fill="#A5B4FC" />
              </g>
            </g>
            <g style={part(1, "translateY(-54px)")}>
              <path d="M96 58 L144 58 L152 80 L140 104 L100 104 L88 80 Z" fill="#EEEDFF" />
              <rect x="96" y="70" width="48" height="20" rx="10" fill="#0E1124" />
            </g>
            <g style={{ opacity: score >= 1 ? 1 : 0 }}>
              <g
                style={{
                  transform: `translate(${eyes[0]}px, ${eyes[1] + (sad ? 3 : 0)}px)`,
                  transition: "transform .1s",
                }}
              >
                <circle cx="109" cy="80" r="4" fill="#A5B4FC" />
                <circle cx="131" cy="80" r="4" fill="#A5B4FC" />
              </g>
            </g>
            <g style={part(10, "translateY(-60px)")}>
              <path d="M98 58 L92 30 L108 46 L120 20 L132 46 L148 30 L142 58 Z" fill="#A5B4FC" stroke="#EEEDFF" strokeWidth="2" strokeLinejoin="round" />
            </g>
          </g>
          <g
            style={{ opacity: score >= 10 ? 1 : 0, transition: "opacity .6s" }}
            fontFamily="monospace"
            fontSize="18"
            fontWeight="700"
            fill="#A5B4FC"
            textAnchor="middle"
          >
            <text className="float" x="22" y="66">{"{ }"}</text>
            <text className="float" x="206" y="58">{"</>"}</text>
            <text className="float" x="24" y="214">{"=>"}</text>
            <text className="float" x="212" y="208">{"[ ]"}</text>
            <text className="float" x="120" y="8">{"#"}</text>
          </g>
          {result > 0 &&
            SPARKS.map(([x, y]) => (
              <circle
                key={`${x},${y}`}
                className="burstA"
                cx="120"
                cy="136"
                r="5"
                fill="#EEEDFF"
                style={{ "--x": `${x}px`, "--y": `${y}px` } as CSSProperties}
              />
            ))}
        </svg>
      </div>
      <strong aria-live="polite">
        {score === 10
          ? "TITAN UNLOCKED"
          : `${FORMS[score]} form · ${10 - score} to Titan`}
      </strong>
      <div className="cells">
        {Array.from({ length: 10 }, (_, i) => (
          <span key={i} className={i < score ? "on" : ""} />
        ))}
      </div>
    </div>
  );
}

function GrowYourTitan() {
  const [index, setIndex] = useState(0);
  const [chosen, setChosen] = useState<number | null>(null);
  const [score, setScore] = useState(0);
  const [, code, options, answer] = CODE[index % CODE.length];
  const pick = (i: number) => {
    if (chosen !== null) return;
    setChosen(i);
    setScore(Math.max(0, Math.min(10, score + (i === answer ? 1 : -1))));
  };
  return (
    <section className="rush">
      <Titan
        score={score}
        turn={index}
        result={chosen === null ? 0 : chosen === answer ? 1 : -1}
      />
      <div className="rush-main">
        <div className="row between">
          <small>GROW YOUR TITAN</small>
          <b aria-live="polite">Score {score} / 10</b>
        </div>
        <b>Guess what the code prints.</b>
        <span>
          Tap an answer. Right adds 1, wrong takes 1. Reach 10 to unlock the
          Titan.
        </span>
        <pre>{code}</pre>
        <div className="options">
          {options.map((text, i) => {
            const right = chosen !== null && i === answer;
            const wrong = chosen === i && i !== answer;
            return (
              <button
                key={text}
                className={right ? "right" : wrong ? "wrong" : ""}
                onClick={() => pick(i)}
              >
                {right ? "✓ " : wrong ? "✗ " : ""}
                {text}
              </button>
            );
          })}
        </div>
        <div className="row between">
          <b aria-live="polite">
            {chosen === null
              ? "Pick an answer"
              : chosen !== answer
                ? "Not quite. −1"
                : "Correct! +1"}
          </b>
          <button
            className="btn outline"
            onClick={() => {
              setIndex(index + 1);
              setChosen(null);
            }}
          >
            Next →
          </button>
        </div>
      </div>
    </section>
  );
}

interface JobCardProps {
  item: ValidatedJobResult;
  alumniStatus: AlumniStatus;
  companyAlumni: CompanyAlumniResult["verified_alumni"];
  companySearchFailed?: boolean;
}

function JobCard({
  item,
  alumniStatus,
  companyAlumni,
  companySearchFailed = false,
}: JobCardProps) {
  const [panel, setPanel] = useState<"" | "alumni" | "why" | "desc">("");
  const toggle = (name: "alumni" | "why" | "desc") =>
    setPanel(panel === name ? "" : name);

  const { job, match } = item;
  const applyHref = job.apply_url || job.url;
  const have = match?.matching_skills ?? [];
  const learn = match?.missing_or_unverified_skills ?? [];
  const whyText =
    match?.explanation ||
    match?.reasoning ||
    "Match details were not provided for this role.";
  const n = companyAlumni.length;

  return (
    <article className="box col">
      <div className="row between">
        <div>
          <h3>{job.title}</h3>
          <div className="muted">
            {[job.company, job.location].filter(Boolean).join(" · ")}
          </div>
        </div>
        <span className="match">{Math.round(item.score)}% match</span>
      </div>
      {(have.length > 0 || learn.length > 0) && (
        <div className="row">
          {have.map((s) => (
            <span key={s} className="skill">
              ✓ {s}
            </span>
          ))}
          {learn.map((s) => (
            <span key={s} className="skill learn">
              + Learn {s}
            </span>
          ))}
        </div>
      )}
      <div className="row">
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
          className="link"
          aria-expanded={panel === "why"}
          onClick={() => toggle("why")}
        >
          Why this match?
        </button>
        <button
          className="link"
          aria-expanded={panel === "desc"}
          onClick={() => toggle("desc")}
        >
          Job description
        </button>
      </div>
      {panel === "why" && <p className="body-text">{whyText}</p>}
      {panel === "desc" && (
        <p className="body-text">
          {job.description || "Full job description was unavailable from the portal."}
        </p>
      )}
      <div className="alumni">
        {alumniStatus === "loading" ? (
          <span className="muted">Finding GCT alumni…</span>
        ) : alumniStatus === "error" ? (
          <span className="muted">Could not check GCT alumni</span>
        ) : alumniStatus === "cancelled" ? (
          <span className="muted">Alumni check stopped</span>
        ) : alumniStatus === "done" && n > 0 ? (
          <button
            className="link"
            aria-expanded={panel === "alumni"}
            onClick={() => toggle("alumni")}
          >
            {n} GCT {n === 1 ? "alumnus" : "alumni"}{" "}
            {panel === "alumni" ? "▴" : "▾"}
          </button>
        ) : alumniStatus === "done" ? (
          <span className="muted">
            {companySearchFailed
              ? "Could not check GCT alumni"
              : "No GCT alumni found"}
          </span>
        ) : null}
        {panel === "alumni" &&
          alumniStatus === "done" &&
          companyAlumni.map((a, idx) => {
            const linkedinUrl = getLinkedInUrl(a.profile_url);
            const subtext = a.education?.years
              ? `GCT batch of ${a.education.years}`
              : a.designation || "";
            return (
              <div key={`${a.full_name}-${idx}`} className="row between">
                <span>
                  <b>{a.full_name}</b>{" "}
                  {subtext && <span className="muted">{subtext}</span>}
                </span>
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
}

const css = `
@import url("https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap");
body{margin:0}
.page{min-height:100vh;background:#F7F7FC;color:#171B34;font-family:'Plus Jakarta Sans',system-ui,sans-serif}
.page button,.page input{font-family:inherit}
.page button{cursor:pointer}
.page button:disabled{opacity:.5;cursor:not-allowed}
.page a{color:#4338CA;font-weight:600}
header{padding:24px;display:flex;justify-content:flex-start;min-height:44px}
main{max-width:960px;margin:0 auto;padding:0 24px 64px;display:flex;flex-direction:column;gap:20px}
h1,h2,h3,p{margin:0}
h2{font-size:20px}h3{font-size:19px}
p{line-height:1.6}
.body-text{overflow-wrap:anywhere}
.row{display:flex;flex-wrap:wrap;align-items:center;gap:10px}
.between{justify-content:space-between}
.col{display:flex;flex-direction:column;gap:14px}
.box{background:#fff;border:1px solid #E6E7F2;border-radius:24px;padding:24px}
.muted{color:#565C78;font-size:14px}
.btn{min-height:44px;padding:0 20px;border-radius:999px;border:1px solid transparent;font-weight:600;font-size:14px;display:inline-flex;align-items:center;justify-content:center;text-decoration:none;cursor:pointer}
.btn.primary{background:#4F46E5;color:#fff}
.btn.dark,.page a.btn.dark{background:#171B34;color:#fff}
.btn.outline{background:#fff;color:#171B34;border-color:#C9CBE6}
.start{align-self:flex-start}
.link{min-height:44px;padding:0 6px;border:0;background:none;color:#4338CA;font-weight:600}
.chip{min-height:44px;padding:0 16px;border-radius:999px;border:0;background:#EEEDFF;color:#3730A3;font-weight:600}
.field{min-height:44px;padding:0 16px;border-radius:999px;border:1px solid #C9CBE6;font-size:14px;max-width:100%;min-width:0;box-sizing:border-box}
.field-years{width:104px}
.hero{display:flex;flex-direction:column;align-items:center;text-align:center;gap:20px;padding-top:24px}
.hero h1{font-size:clamp(36px,7vw,52px);line-height:1.1;font-weight:800;letter-spacing:-.03em}
.hero h1 span{color:#4F46E5}
.drop{width:100%;max-width:640px;box-sizing:border-box;padding:48px 24px;background:#fff;border:2px dashed #A5A8F0;border-radius:28px;display:flex;flex-direction:column;align-items:center;gap:14px}
.drop.over{background:#EEEDFF;border-color:#4F46E5}
.drop input{position:absolute;opacity:0;width:1px;height:1px}
.drop label:focus-within{outline:3px solid #A5B4FC}
.radar-box{display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:32px}
.radar{position:relative;width:260px;height:260px;border-radius:50%;background:#F7F7FC;border:2px solid #C9CBE6;overflow:hidden;flex:none}
.ring{position:absolute;border:1px solid #D9DAEA;border-radius:50%}
.ring.outer{inset:43px}.ring.inner{inset:87px}
.sweep{position:absolute;inset:0;border-radius:50%;background:conic-gradient(rgba(79,70,229,.35),transparent 90deg);animation:spin 3s linear infinite}
.dot{position:absolute;width:14px;height:14px;border-radius:50%;background:#4F46E5;box-shadow:0 0 0 6px rgba(79,70,229,.18);animation:pop .5s ease-out}
.you{position:absolute;left:107px;top:107px;width:46px;height:46px;border-radius:50%;background:#171B34;color:#fff;display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:800}
.radar-text{flex:1 1 280px;display:flex;flex-direction:column;gap:14px}
.radar-text small{color:#4F46E5;font-weight:700}
.radar-text h1{font-size:28px;line-height:1.2}
.match{padding:8px 14px;border-radius:999px;background:#EEEDFF;color:#3730A3;font-weight:800;font-size:14px}
.skill{padding:6px 12px;border-radius:10px;background:#EEEDFF;color:#3730A3;font-size:13px;font-weight:600}
.skill.learn{background:#fff;color:#565C78;border:1px dashed #C9CBE6}
.alumni{border-top:1px solid #EEEFF6;padding-top:8px;display:flex;flex-direction:column;align-items:stretch;gap:8px}
.alumni>.link{align-self:flex-start}
.rush{background:#171B34;color:#fff;border-radius:24px;padding:24px;display:flex;flex-wrap:wrap;gap:24px}
.rush-main{flex:999 1 420px;min-width:0;display:flex;flex-direction:column;gap:14px}
.rush small{color:#C7C9FF;font-weight:700}
.rush pre{margin:0;padding:16px;border-radius:14px;background:#0E1124;font-size:16px;line-height:1.5;white-space:pre-wrap;overflow-x:auto;word-break:break-word}
.options{display:flex;flex-wrap:wrap;gap:10px}
.options button{flex:1 1 40%;min-height:52px;padding:8px 12px;border-radius:14px;border:2px solid #3D4470;background:transparent;color:#fff;font-weight:700;font-size:16px}
.options button.right{background:#4F46E5;border-color:#A5B4FC}
.options button.wrong{border-color:#A5B4FC}
.titan{flex:1 1 260px;min-width:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px}
.titan svg{max-width:100%;overflow:visible}
.titan strong{font-size:14px;color:#C7C9FF;text-align:center}
.cells{display:flex;gap:4px;max-width:100%}
.cells span{width:16px;height:6px;border-radius:3px;background:#3D4470}
.cells span.on{background:#A5B4FC}
.core{transform-origin:120px 136px;animation:beat 1.4s ease-in-out infinite}
@keyframes beat{50%{transform:scale(1.3)}}
.float{animation:float 3s ease-in-out infinite}
@keyframes float{50%{transform:translateY(-8px)}}
.burstA,.burstB{animation:fly .7s ease-out forwards}
.burstB{animation-name:fly2}
@keyframes fly{from{transform:translate(0,0)}to{transform:translate(var(--x),var(--y));opacity:0}}
@keyframes fly2{from{transform:translate(0,0)}to{transform:translate(var(--x),var(--y));opacity:0}}
.shake{animation:shake .5s}
@keyframes shake{20%,60%{transform:translateX(-9px)}40%,80%{transform:translateX(9px)}}
@keyframes spin{to{transform:rotate(360deg)}}
@keyframes pop{from{transform:scale(0)}}
@media (max-width:480px){
  header,main{padding-left:16px;padding-right:16px}
  .box,.rush{padding:18px}
  .rush{gap:18px}
  .radar-box{gap:20px}
}
@media (max-width:350px){
  header,main{padding-left:12px;padding-right:12px}
  .radar-box{padding:14px}
}
@media (prefers-reduced-motion:reduce){.sweep,.dot{animation:none}.core,.float,.shake{animation:none}.burstA,.burstB{display:none}.titan g{transition:none!important}}
`;
