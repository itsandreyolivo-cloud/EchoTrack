# Basura Tracker

A vanilla HTML/CSS/JavaScript app with a Python standard-library API and SQLite database. Python 3.9 or newer is required; there are no external packages.

## Run

Start the **Serve Basura Tracker** task in VS Code, or run:

```sh
python3 server/app.py
```

Open http://127.0.0.1:4174. Do not use Live Server or `python -m http.server`; those static servers cannot provide the authenticated API.

## Test accounts

| Role | Email | Password |
| --- | --- | --- |
| Barangay official | `admin@gmail.com` | `admin123` |
| Collector | `basura@gmail.com` | `basura123` |
| Resident | `resident@gmail.com` | `resident123` |

## Persistence and access

SQLite records are stored in `data/basura-tracker.sqlite3` by default. Set `BASURA_DB_PATH` to use another database file. Schedules are saved on form submission or status change, include creator/role and timestamps, and are soft-deleted. Residents can manage their own requests, officials manage schedules in their barangay, and collectors can update only assigned schedules. The server enforces these scopes.

Sessions use expiring HttpOnly cookies and are stored separately from schedules. Logging out removes the session only. Incomplete schedule forms are drafted in browser `localStorage` per account and warn before navigating away; drafts are not authoritative schedule records.

Run the backend checks with:

```sh
python3 -m unittest discover -s tests
```

## Demo limitation

The built-in accounts and their credentials are for local testing only. Passwords are hashed in SQLite, but the accounts are predefined and this app has not had a production security review. Do not expose it to the public internet or enter real personal information.
