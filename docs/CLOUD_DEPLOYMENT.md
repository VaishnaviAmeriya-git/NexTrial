# NexTrial — ₹0 Cloud Deployment Runbook (Cloudflare Pages + Render Free + MongoDB Atlas M0)

> **Budget Guarantee**: Total cost = **₹0**. No credit card or billing activation is required on Cloudflare Pages Free, Render Free, or MongoDB Atlas M0 Free.

---

## 1. MongoDB Atlas M0 Free (Persistent Database, 512 MB)
1. Sign up / sign in at **MongoDB Atlas** -> create a **Free (`M0`)** cluster (choose AWS region close to your Render region, e.g. Singapore or Oregon).
2. Create a database user (`Database Access` -> `readWrite` on database `nextrial` only) with a strong 24+ char password.
3. Under `Network Access`:
   - Add Render's published shared outbound CIDR ranges for your region, **or** `0.0.0.0/0` (temporary exhibition access protected by TLS + DB password). Never store real patient data.
4. Copy the connection string:
   ```
   mongodb+srv://<dbUser>:<dbPass>@<cluster>.mongodb.net/nextrial?retryWrites=true&w=majority
   ```

---

## 2. Render Free Docker Web Service (Combined Express API + Internal FastAPI ML)
1. Sign up / sign in at **Render** with GitHub -> **New -> Blueprint** (or **New -> Web Service -> Docker**), select `VaishnaviAmeriya-git/NexTrial` (`main` branch), and point to [render.yaml](file:///c:/Users/vaish/OneDrive/Desktop/NexTrial/render.yaml) / [Dockerfile.cloud](file:///c:/Users/vaish/OneDrive/Desktop/NexTrial/Dockerfile.cloud).
2. Verify **Instance Type = Free ($0/month, 512 MB RAM)** — do **not** add paid disks or paid upgrades.
3. Set these Environment Variables in Render before first deploy:
   - `NODE_ENV=production`
   - `MONGO_URI=<your Atlas M0 SRV URI>`
   - `COOKIE_SECURE=true`
   - `COOKIE_SAMESITE=none`
   - `CORS_ORIGINS=https://<your-pages-project>.pages.dev` *(update right after Step 3)*
   - `CLIENT_URL=https://<your-pages-project>.pages.dev` *(update right after Step 3)*
   - `JWT_SECRET=<random-64-hex>`
   - `JWT_REFRESH_SECRET=<random-96-hex>`
   - `ML_INTERNAL_KEY=<random-48-hex>`
   - `ADMIN_NAME=NexTrial Administrator`
   - `ADMIN_EMAIL=<your-admin-email>`
   - `ADMIN_PASSWORD=<strong-admin-password>` *(remove after first Admin login verifies)*
   - `DEMO_COHORT_CSV_PATH=/app/ml-service/data/demo_cohort_v1.csv`
4. Deploy and verify `https://<your-render-service>.onrender.com/api/v1/health` returns `200 OK`.
   - `scripts/start-cloud.sh` automatically boots FastAPI internally on `127.0.0.1:8000` (`X-Internal-Key` protected), runs `node seed/bootstrapAdmin.js` idempotently to create your first Admin account, and binds Express to `$PORT`.

---

## 3. Cloudflare Pages Free (Public HTTPS Frontend)
1. Sign up / sign in at **Cloudflare Dashboard -> Workers & Pages -> Create -> Pages -> Connect to Git** -> select `VaishnaviAmeriya-git/NexTrial` (`main`).
2. Build settings:
   - **Framework preset**: Vite
   - **Root directory**: `client`
   - **Build command**: `npm run build`
   - **Build output directory**: `dist`
3. Build Environment Variables:
   - `VITE_API_URL=https://<your-render-service>.onrender.com/api/v1`
   - `VITE_DEMO_MODE=false`
4. Deploy to obtain your public `https://<your-pages-project>.pages.dev` URL, then update `CORS_ORIGINS` and `CLIENT_URL` on Render to match that exact `*.pages.dev` URL.
5. Open `https://<your-pages-project>.pages.dev` from desktop & mobile:
   - Register a new user via **Register** tab -> confirm `Pending` notice & blocked login.
   - Sign in with your `ADMIN_EMAIL` / `ADMIN_PASSWORD` -> **Admin -> User Management** -> approve the registration and assign a role.
