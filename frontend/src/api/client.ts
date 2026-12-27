import type {
  AlumniPipelineReport,
  HealthStatus,
  ResumeParseResponse,
  SearchPreferencesRequest,
  SearchResponsePayload,
  SearchStreamEvent,
  ValidatedJobResult,
} from '../types';

const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/+$/, '');

function apiUrl(path: string): string {
  return `${API_BASE}${path}`;
}

async function parseErrorDetail(response: Response): Promise<string> {
  try {
    const data = await response.json();
    if (typeof data?.detail === 'string') return data.detail;
    if (typeof data?.message === 'string') return data.message;
  } catch {
    // Ignore non-JSON error body
  }
  return `Request failed with status ${response.status}`;
}

export async function fetchHealth(signal?: AbortSignal): Promise<HealthStatus> {
  const res = await fetch(apiUrl('/api/health'), { signal });
  if (!res.ok) throw new Error(await parseErrorDetail(res));
  return res.json();
}

export async function fetchSampleResumeFile(signal?: AbortSignal): Promise<File> {
  const res = await fetch('/Sample-resume.pdf', { signal });
  if (!res.ok) {
    throw new Error('Could not load sample resume PDF.');
  }
  const blob = await res.blob();
  return new File([blob], 'Sample-resume.pdf', { type: 'application/pdf' });
}

export async function parseResumeFile(
  file: File,
  signal?: AbortSignal,
): Promise<ResumeParseResponse> {
  const formData = new FormData();
  formData.append('file', file);

  const res = await fetch(apiUrl('/api/resume/parse'), {
    method: 'POST',
    body: formData,
    signal,
  });

  if (!res.ok) {
    throw new Error(await parseErrorDetail(res));
  }
  return res.json();
}

export async function cancelJobSearch(taskId: string): Promise<void> {
  try {
    await fetch(apiUrl(`/api/jobs/search/${taskId}/cancel`), {
      method: 'POST',
      keepalive: true,
    });
  } catch {
    // Best-effort cancellation on backend
  }
}

export async function runStreamingJobSearch(
  prefs: SearchPreferencesRequest,
  onProgress: (event: SearchStreamEvent) => void,
  signal?: AbortSignal,
): Promise<SearchResponsePayload> {
  const startRes = await fetch(apiUrl('/api/jobs/search/start'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(prefs),
    signal,
  });

  if (!startRes.ok) {
    throw new Error(await parseErrorDetail(startRes));
  }

  const { task_id } = (await startRes.json()) as { task_id: string };

  return new Promise<SearchResponsePayload>((resolve, reject) => {
    let settled = false;
    let pollTimer: number | null = null;
    const eventSource = new EventSource(apiUrl(`/api/jobs/search/${task_id}/stream`));

    const onAbort = () => {
      if (!settled) {
        settled = true;
        cleanup();
        void cancelJobSearch(task_id);
        reject(new DOMException('Search aborted by user.', 'AbortError'));
      }
    };

    const cleanup = () => {
      eventSource.close();
      if (pollTimer !== null) {
        window.clearInterval(pollTimer);
        pollTimer = null;
      }
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
    };

    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort);
    }

    const handleEventPayload = (ev: SearchStreamEvent) => {
      if (settled) return;
      onProgress(ev);
      if (ev.status === 'completed' && ev.result) {
        settled = true;
        cleanup();
        resolve(ev.result);
      } else if (ev.status === 'cancelled') {
        settled = true;
        cleanup();
        reject(new DOMException('Search cancelled.', 'AbortError'));
      } else if (ev.status === 'failed') {
        settled = true;
        cleanup();
        reject(new Error(ev.error || ev.message || 'Job search pipeline failed.'));
      }
    };

    eventSource.onmessage = (messageEvent) => {
      try {
        const parsed = JSON.parse(messageEvent.data) as SearchStreamEvent;
        handleEventPayload(parsed);
      } catch {
        // Ignore transient malformed chunk
      }
    };

    const startPollingFallback = () => {
      if (pollTimer !== null || settled) return;
      let transientErrors = 0;
      pollTimer = window.setInterval(async () => {
        try {
          const pollRes = await fetch(apiUrl(`/api/jobs/search/${task_id}`), { signal });
          if (pollRes.status === 404) {
            throw new Error(await parseErrorDetail(pollRes));
          }
          if (!pollRes.ok) {
            transientErrors += 1;
            if (transientErrors >= 8) {
              throw new Error(await parseErrorDetail(pollRes));
            }
            return;
          }
          transientErrors = 0;
          const state = (await pollRes.json()) as SearchStreamEvent;
          handleEventPayload(state);
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') {
            if (!settled) {
              settled = true;
              cleanup();
              reject(err);
            }
            return;
          }
          transientErrors += 1;
          if (transientErrors < 8 && !settled) {
            return;
          }
          if (!settled) {
            settled = true;
            cleanup();
            reject(
              err instanceof Error
                ? err.message
                  ? err
                  : new Error('Search connection interrupted.')
                : new Error('Search connection interrupted.'),
            );
          }
        }
      }, 1200);
    };

    eventSource.onerror = () => {
      eventSource.close();
      startPollingFallback();
    };
  });
}

export async function searchVerifiedAlumni(
  jobs: ValidatedJobResult[],
  companyName?: string | null,
  signal?: AbortSignal,
): Promise<AlumniPipelineReport> {
  const res = await fetch(apiUrl('/api/alumni/search'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jobs,
      company_name: companyName ?? null,
    }),
    signal,
  });

  if (!res.ok) {
    throw new Error(await parseErrorDetail(res));
  }
  return res.json();
}

export async function downloadAlumniCsv(report: AlumniPipelineReport): Promise<void> {
  const res = await fetch(apiUrl('/api/alumni/csv'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(report),
  });

  if (!res.ok) {
    throw new Error(await parseErrorDetail(res));
  }

  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = 'verified_gct_alumni.csv';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}
