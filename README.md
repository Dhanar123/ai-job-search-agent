# 🔍 AI Job Search Agent

An autonomous, end-to-end job search and matching application built with Python and Streamlit. The agent ingests candidate resumes, discovers live postings across multiple public ATS providers (Greenhouse, Lever, Ashby, and RSS), performs deterministic rule filtering, extracts full job descriptions, evaluates qualification alignment with an LLM, verifies HTTPS link validity and vacancy status, and presents verified jobs with transparent rationales.

---

## 🌟 Key Features

1. **Multi-Source Discovery (Step 1–3)**:
   - Greenhouse public job boards (e.g., GitLab).
   - Lever public postings (e.g., Spotify).
   - Ashby job board endpoints (e.g., Ashby).
   - RSS job feeds (e.g., We Work Remotely).

2. **Resume PDF Parsing & Candidate Profile (Step 2)**:
   - Multi-strategy PyMuPDF text extraction.
   - LLM structured candidate profile extraction (skills, experience, preferences).
   - Friendly guidance for scanned / image-only documents.

3. **Deterministic Filtering & Deduplication (Step 4)**:
   - Title and keyword matching.
   - Exclusion keywords.
   - Location and remote-only constraints.
   - Multi-currency salary filtering (INR / LPA, Lakhs, USD, EUR) with automatic conversion.
   - Canonical URL and provider ID cross-source deduplication.

4. **Description Extraction & Structured Data (Step 5)**:
   - Full description retrieval from provider APIs or public web pages (JSON-LD and HTML).
   - Retrieval status tracking: `complete`, `partial`, `unavailable`.
   - Anti-fabrication guarantees: original job and application URLs are preserved.

5. **Evidence-Based AI Matching & Qualification Scoring (Step 6)**:
   - Objective match score (0 to 100) based strictly on evidenced qualifications.
   - Matching skills vs. unverified/missing qualifications breakdown.
   - Separate rule-based eligibility vs. AI match score.
   - Single high-limit LLM model (`qwen/qwen3.8-27b`) with automatic retry and rate-limit backoff.

6. **Link Validation & Vacancy Verification (Step 7)**:
   - Strict HTTPS validation.
   - Live provider vacancy checking (Greenhouse, Lever, Ashby).
   - Anti-assumption rule: URL responsiveness alone never claims a job is open.
   - Exclusion of confirmed expired or closed listings (404/410).

7. **Reviewable Pre-Application UI (Step 8 & 9)**:
   - Expandable **"View Job Description"** in each job card.
   - Match rationale and transparent uncertainty notes.
   - Direct clickable **"Apply on [Company] ↗"** link opening the original posting in a new browser tab.
   - Zero automated application submissions.

8. **Verified Alumni Finder (Step 10)**:
   - For every company discovered in active job postings, discovers verified alumni of the target institution (default: Government College of Technology / GCT).
   - Multi-stage pipeline: company extraction -> text normalization -> conservative fuzzy deduplication -> targeted query generation -> search API client -> LLM candidate extraction -> dual independent evidence verification (education + current employment) -> Pydantic validation -> selection of all verified alumni.
   - Non-negotiable evidence rule: requires verifiable public quotes and source URLs for both college affiliation and current employer.
   - Preserves all verified candidates; never drops verified candidates due to ranking.

---

## 🎓 Verified Alumni Finder & Limits

The Verified Alumni Finder searches public web directories (such as public LinkedIn profiles and official university/company pages) via search APIs (Serper, Brave, or Tavily).

### Verification Rules
- **Education Evidence**: The candidate name and college (or accepted alias) must appear in the source text.
- **Current Employment Evidence**: The candidate must be explicitly evidenced as currently working at the company. Past, former, ex-, or end-dated roles are rejected.
- **Name-Collision Guard**: Prevents attributing education and employment from unrelated people sharing the same name.
- **Strict Validation**: Candidates must have verifiable quotes and URLs for both claims before receiving the verified badge.

### Compliance & Limits
- **Public Data Only**: Operates strictly on search engine snippets and public pages. Does not bypass login walls, scrape authenticated sessions, or violate third-party terms of service.
- **Rate & Quota Limits**: API calls are capped per run (`ALUMNI_MAX_API_CALLS`) with bounded concurrency and exponential backoff to respect search provider quotas.
- **Uncertainty Preservation**: If a candidate only has education evidence but not current employment (or vice versa), they are categorized as rejected / unverified and omitted from the alumni list.
---
## Architecture Diagram
MAIN ARCHITECTURE:

<img width="1149" height="592" alt="Screenshot 2026-12-01 220546" src="https://github.com/user-attachments/assets/f93af6bf-3554-4ea4-a2cd-2ca4e92f8116" />

GCT ALUMNI FEATURE:

<img width="1100" height="518" alt="GCT ALUMNI FEATURE" src="https://github.com/user-attachments/assets/78319f9c-2caa-4f28-9910-9113ae92eb6b" />

---
## LIVE LINK: 
https://ai-job-search-agent-5n1z.onrender.com/
Deployed using Render
https://ai-job-search-agents.streamlit.app/#ai-job-search-agent
Deployed using streamlit
---

## 🚀 Quick Start

### 1. Project Structure
- **`backend/`**: FastAPI server (`api/server.py`), multi-ATS portal providers, filtering, AI matching, GCT alumni pipeline, and `requirements.txt`
- **`frontend/`**: React 18 + TypeScript + Vite SPA
- **`.github/workflows/ci-cd.yml`**: Automated backend pytest, health check, frontend build, and Docker verification

### 2. Configure & Run Backend
```bash
cd backend
python -m venv .venv
# Windows: .venv\Scripts\activate | Unix: source .venv/bin/activate
pip install -r requirements.txt
uvicorn api.server:app --reload --port 8000
```
Verify readiness at `http://127.0.0.1:8000/health` or `http://127.0.0.1:8000/api/health`.

### 3. Run Frontend
```bash
cd frontend
npm install
npm run dev
```
Open your browser at `http://localhost:5173`.

---

## 🧪 Testing

```bash
cd backend
pip install -r requirements-dev.txt
pytest tests/test_api.py tests/test_company_portals.py tests/test_google_jobs.py tests/test_filtering.py tests/alumni/ -v
```

---

## ☁️ Deployment

For CI/CD pipelines, Docker Compose, and deployment setup on the `DEPLOYMENT` branch, see [DEPLOYMENT.md](DEPLOYMENT.md).
