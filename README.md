# ViralLens Docs

Multi-user "chat with your documents" web app using RAG.

## Prerequisites

- Node.js >= 22.13

## How to Run

1. Copy the example environment file:
   ```bash
   cp .env.example .env
   ```
2. Install dependencies:
   ```bash
   npm install
   ```
3. Start both frontend and backend in development mode:
   ```bash
   npm run dev
   ```
   - Frontend: http://localhost:3000
   - Backend: http://localhost:4000 (health check: http://localhost:4000/api/health)

## Build

```bash
npm run build
```
