# Deployment & CI/CD Guide (`DEPLOYMENT` Branch)

This repository is organized into independent **backend** and **frontend** workspaces ready for CI/CD automation, Docker Compose, or separate cloud hosting.

---

## 1. Project Structure

```text
ai-job-search-agent/
├── .github/workflows/ci-cd.yml   # GitHub Actions: pytest, health checks, tsc/vite build, Docker build
├── backend/
│   ├── api/server.py             # FastAPI backend & SSE job streaming API (/health, /api/health)
│   ├── data/                     # Portal catalogs & employer directories
│   ├── providers/                # Greenhouse, Lever, Ashby, SmartRecruiters, Workable, Gem, RSS
│   ├── services/                 # Resume parsing, filtering, matching, validation & GCT alumni pipeline
│   ├── tests/                    # Backend pytest suite (API, portals, filtering, matching, alumni)
│   ├── requirements.txt          # Backend production Python dependencies
│   ├── requirements-dev.txt      # Includes pytest & pytest-asyncio for CI
│   └── Dockerfile                # FastAPI + Uvicorn container image with HEALTHCHECK
├── frontend/
│   ├── src/                      # React 18 + TypeScript + Vite UI
│   ├── package.json              # React dependencies & build scripts
│   ├── nginx.conf                # Nginx static SPA server + /api/ & SSE reverse proxy
│   └── Dockerfile                # Multi-stage Node 20 -> Nginx Alpine container image
├── docker-compose.yml            # Full-stack Docker setup with backend health dependency
└── .env.example                  # Shared environment variable template
```

---

## 2. Backend Health Check Endpoints

The FastAPI backend (`backend/api/server.py`) exposes two non-blocking readiness endpoints suitable for Docker `HEALTHCHECK`, Kubernetes probes, Render, Railway, and GitHub Actions smoke tests:

- `GET /health`
- `GET /api/health`

Sample `200 OK` JSON payload:
```json
{
  "status": "ok",
  "service": "ai-job-search-agent-backend",
  "version": "2.0.0",
  "ai_provider": "Groq",
  "ai_model": "qwen/qwen3.8-27b",
  "ai_configured": true,
  "search_provider": "serper",
  "alumni_configured": true,
  "portals_active": 180,
  "portal_summary": {
    "curated_companies": 178,
    "directory_companies": 20390,
    "platforms": 6
  }
}
```

---

## 3. Environment Variables

| Variable | Required | Default | Description |
| :--- | :---: | :--- | :--- |
| `GROQ_API_KEY` | Recommended | *None* | Groq API key for resume extraction, AI matching & alumni verification |
| `GROQ_MODEL` | No | `qwen/qwen3.8-27b` | Groq chat model ID |
| `OPENAI_API_KEY` | Optional | *None* | Alternative LLM provider key |
| `SERPER_API_KEY` | For Alumni | *None* | Serper search API key for verified GCT alumni discovery |
| `SEARCH_PROVIDER` | No | `serper` | `serper`, `brave`, or `tavily` |
| `CORS_ALLOW_ORIGINS` | No | `*` | Comma-separated allowed origins for split frontend hosting |
| `VITE_API_BASE_URL` | Split Deploy | `""` | Backend URL used at build time when frontend is hosted on another domain |

---

## 4. Running Locally

### Option A: Docker Compose (Recommended Full Stack)
```bash
cp .env.example .env
docker compose up --build
```
- Frontend UI: `http://localhost:8080`
- Backend API & Swagger Docs: `http://localhost:8000/docs`
- Health Check: `http://localhost:8000/health` and `http://localhost:8000/api/health`

### Option B: Separate Terminals (Development)
1. **Backend**:
   ```bash
   cd backend
   python -m venv .venv
   # Windows: .venv\Scripts\activate | Unix: source .venv/bin/activate
   pip install -r requirements-dev.txt
   uvicorn api.server:app --reload --port 8000
   ```
2. **Frontend**:
   ```bash
   cd frontend
   npm install
   npm run dev
   ```
   Open `http://localhost:5173`.

### Option C: Single-Process FastAPI Serving Built Frontend
```bash
cd frontend && npm ci && npm run build
cd ../backend && uvicorn api.server:app --host 0.0.0.0 --port 8000
```
Open `http://127.0.0.1:8000`.
