# JRE Production Board — Deployment Guide

## What This Is

A web application for tracking all active and pending jobs at James River Exteriors. Your PMs log in, see the board, and update their own jobs. You (Brian) have admin access to edit anything and manage users.

## What You Need

1. A free GitHub account (github.com)
2. A Render.com account (free to sign up, ~$7/month for the app)
3. 30 minutes

## Step-by-Step Deployment

### Step 1: Get the Code on GitHub

1. Go to **github.com** and sign in (or create an account)
2. Click the **+** in the top right → **New repository**
3. Name it `jre-production-board`, set it to **Private**, click **Create repository**
4. Upload all the files from this project folder to that repository
   - Click "uploading an existing file" on the empty repo page
   - Drag the entire contents of this folder in
   - Click **Commit changes**

### Step 2: Deploy on Render.com

1. Go to **render.com** and sign up (use "Sign up with GitHub" — easiest)
2. Click **New** → **Web Service**
3. Connect your GitHub repo (`jre-production-board`)
4. Configure these settings:
   - **Name:** `jre-production-board`
   - **Runtime:** Node
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
5. Under **Environment Variables**, add:
   - `JWT_SECRET` = (type a random string, at least 32 characters — mash your keyboard)
   - `DB_PATH` = `/opt/render/project/data/production.db`
6. Under **Disk**, click **Add Disk**:
   - **Mount Path:** `/opt/render/project/data`
   - **Size:** 1 GB (plenty for years of data)
7. Click **Create Web Service**

Render will build and deploy your app. This takes 2-3 minutes.

### Step 3: Seed the Database

Once the deploy finishes and shows "Live":

1. Go to your service's **Shell** tab in Render
2. Type: `node seed.js`
3. Press Enter

This creates all the user accounts and loads sample jobs.

### Step 4: Log In

1. Your app URL will be something like: `https://jre-production-board.onrender.com`
2. Log in as: **brian** / **jre2026**
3. Have each PM log in with their last name: **gladwell** / **jre2026**, etc.

**IMPORTANT: Change all passwords after first login.** The default password is the same for everyone.

---

## User Accounts

| Username     | Display Name | Role  | Default Password |
|-------------|-------------|-------|-----------------|
| brian        | Brian        | Admin | jre2026         |
| gladwell     | Gladwell     | PM    | jre2026         |
| weaver       | Weaver       | PM    | jre2026         |
| butner       | Butner       | PM    | jre2026         |
| castellanos  | Castellanos  | PM    | jre2026         |
| bankston     | Bankston     | PM    | jre2026         |
| hunter       | Hunter       | PM    | jre2026         |

### Permissions

- **Admin (Brian):** Can view and edit ALL jobs, delete jobs, create new users
- **PM:** Can view all jobs, but can only edit jobs assigned to them. Can add new jobs.

---

## How It Works

### Views
- **Status Board:** Kanban columns — Delayed, Active, Completing, Pending Mob
- **By Crew:** Jobs grouped by crew assignment, shows In-House vs MMA Sub for Thomas
- **By Type:** Jobs grouped by division (Unit Masonry, EIFS, etc.)
- **List:** Table view with all jobs

### Filters
- **All Types** — filter to one job type
- **All PMs** — filter to one PM's jobs
- **All Crews** — filter to one crew

### Adding a Job
1. Click **+ Add Job**
2. Fill in the fields (crew dropdown changes based on job type)
3. If you pick J. Thomas, a Labor Type field appears (JRE In-House or MMA Sub)
4. Click **Add**

### Editing a Job
1. Click a job card to expand it
2. Click **Edit Job**
3. Update any fields and click **Save Changes**
4. All changes are logged with who made them and when

---

## Crew-to-Job-Type Mapping

| Job Type         | Available Crews                    |
|-----------------|------------------------------------|
| Unit Masonry     | K. Harper, M. Hennig, D. Johnson, J. Thomas |
| EIFS/Stucco      | MC Stucco                          |
| Siding & Trim    | S Trim, ML Exteriors               |
| Joint Sealants   | MC Stucco, Bankston                |
| Stone            | Stone Quality, J&J Stoneworks      |
| Comm/Res Repairs | MC Stucco, Bankston                |
| Package Project  | All of the above                   |

**J. Thomas** is the only crew with a Labor Type field:
- **JRE** = In-House labor (your guys)
- **MMA** = Subcontracted labor

---

## Monthly Cost

- **Render Starter:** $7/month (includes the persistent disk for the database)
- **That's it.** No other services needed.

---

## Troubleshooting

**"Invalid credentials" on login:**
Make sure you ran `node seed.js` in the Render shell.

**App shows "Loading..." forever:**
Check the Render logs tab — usually a database issue. Re-run `node seed.js`.

**PM can't edit a job:**
They can only edit jobs where the PM field matches their display name. Brian (admin) can edit any job.

**Need to add a new PM:**
Brian logs in → use the API directly for now:
```
POST /api/users
{ "username": "newpm", "password": "jre2026", "display_name": "NewPM", "role": "pm" }
```
(A user management screen can be added later.)

---

## Future Enhancements

Things we can add when you're ready:

- Password change screen in the app
- User management panel for Brian
- Email/text notifications when job status changes
- Mobile-optimized view for jobsite updates
- Integration with your billings vs. cost spreadsheet
- Photo attachments per job
- Auto-detect when a crew finishes and needs reassignment
