<div align="center">

# Hotel PMS

**A web-based Property Management System for hotel front-desk operations, built around data integrity: consistency is enforced by the database, not just by application code.**

Reservations · Check-in / check-out · Room rack · Night audit · Occupancy forecast

![Python](https://img.shields.io/badge/Python-3.11-3776AB?style=flat-square&logo=python&logoColor=white)
![Django](https://img.shields.io/badge/Django-5.x-092E20?style=flat-square&logo=django&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-4169E1?style=flat-square&logo=postgresql&logoColor=white)
![React](https://img.shields.io/badge/React-18-61DAFB?style=flat-square&logo=react&logoColor=black)
![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-3-06B6D4?style=flat-square&logo=tailwindcss&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?style=flat-square&logo=docker&logoColor=white)

[Overview](#overview) · [Highlights](#engineering-highlights) · [Features](#features) · [Architecture](#architecture) · [Quick start](#quick-start) · [API](#api-overview) · [Trade-offs](#scope-and-trade-offs) · [Installation](#installation-and-configuration)

</div>

---

## Overview

Hotel PMS is a full-stack web application for the daily work of a hotel's front desk: taking and amending reservations, checking guests in and out, tracking the housekeeping status of every room, closing the business day and forecasting occupancy.

It follows how hotels actually operate. The system runs on an **operational date** instead of the calendar date: the day advances only when the night audit is run, and every "arrivals today" or "departures today" list is derived from it. A reservation records the **room type that was sold** separately from the **physical room**, which can be assigned later (a *floating* reservation), the way professional PMS software works.

The workflows come from real front-desk practice rather than textbook models: the project was designed by someone with 10 years in hotel operations.

<details>
<summary><b>New to hotel software? Key terms in 30 seconds</b></summary>

| Term | Meaning |
|---|---|
| **PMS** | Property Management System: the software a hotel runs its front desk on |
| **Night audit** | End-of-day routine: marks no-shows and moves the operational date forward |
| **Operational date** | The hotel's own "today"; it changes only after the night audit |
| **No-show** | A guest who neither arrived nor cancelled |
| **Floating reservation** | A reservation with a room type but no physical room assigned yet |
| **VC · VD · OC · OD · OOO** | Housekeeping codes: Vacant Clean, Vacant Dirty, Occupied Clean, Occupied Dirty, Out of Order |
| **Overbooking** | Selling more rooms than exist (occupancy above 100%) |
| **TCKN** | Turkish national ID number (11 digits) |

</details>

## Screenshots

<p align="center">
  <img src="docs/images/dashboardandroomselector.gif" alt="Operations dashboard with tabs, counters and filters" width="100%">
</p>
<p align="center">
  <sub><b>Operations dashboard</b>: eight reservation tabs, counters, filters, sorting and room assignment in one screen</sub>
</p>
<p align="center">
  <img src="docs/images/forecast.gif" alt="Occupancy forecast" width="100%">
</p>
<p align="center">
  <sub><b>Operations dashboard</b>: Occupancy forecast: daily occupancy across any date range, room type filter, chart and overbooking warning in one view</sub>
</p>
<p align="center">
  <img src="docs/images/roomrack.gif" alt="Roomrack" width="100%">
</p>
<p align="center">
  <sub><b>Operations dashboard</b>: Room rack: every room by floor, housekeeping status, current or upcoming guest, and direct reservation creation in one view</sub>
</p>
<p align="center">
  <img src="docs/images/newreservationmodalandroomselector.gif" alt="NewReservationModal" width="100%">
</p>
<p align="center">
  <sub><b>Operations dashboard</b>: New reservation modal: guest selection or creation, stay dates, room type, agency, and room assignment in one view</sub>
</p>



<table>
  <tr>
    <td width="50%"><img src="docs/images/room-rack.png" alt="Room rack grouped by floor"></td>
    <td width="50%"><img src="docs/images/forecast.png" alt="Occupancy forecast chart and table"></td>
  </tr>
  <tr>
    <td align="center"><sub><b>Room rack</b>: every room by floor, with housekeeping status and current or upcoming guest</sub></td>
    <td align="center"><sub><b>Occupancy forecast</b>: daily occupancy for any date range, with overbooking warning</sub></td>
  </tr>
</table>

## Engineering highlights

Hotel software fails in expensive ways: a double-booked room, a guest record overwritten by the wrong person, a business day closed halfway. The design decisions below target those failures directly.

| Decision | What it does | Where |
|---|---|---|
| **Double-booking is blocked by the database** | A PostgreSQL `ExclusionConstraint` on a `daterange` (GiST index via `btree_gist`) rejects overlapping `RESERVED` / `IN_HOUSE` stays for the same room. Model validation returns friendly errors first; the constraint is the last line of defence if application code ever gets it wrong. | `reservations/models.py` |
| **Concurrency-safe operations** | Check-in, room assignment and guest resolution take row locks (`select_for_update`) inside atomic transactions. A race between two simultaneous guest inserts is caught (`IntegrityError`) and resolved by looking the record up again instead of failing. | `reservations/services.py`, `guests/services.py` |
| **All-or-nothing night audit** | The pre-check, no-show marking (one bulk `UPDATE`) and the operational-date advance run in a single transaction. If any step fails, nothing is applied. | `reservations/` |
| **Layered architecture** | Views handle HTTP only. Reads go through selectors, writes go through services that hold the business rules explicitly (no hidden signals), and models own constraints and state rules. | `views.py` → `selectors.py` / `services.py` → `models.py` |
| **Efficient queries** | A single `select_related` + `Prefetch` entry point prevents N+1 queries; the dashboard counters come from one `aggregate` with `Count(filter=…)`; the forecast uses two queries and an in-memory O(N) merge instead of one query per day. | `reservations/selectors.py` |
| **Guest snapshots** | Every reservation keeps its own copy of the guest data, so correcting a phone number on one stay never rewrites the guest's other stays. The shared guest profile holds identity only. | `reservations/guest_snapshot.py` |
| **Identity integrity** | Turkish national IDs (TCKN) are checked with the official Mod-10 / Mod-11 algorithm. If an ID belongs to a guest with a different name, the API returns `409 Conflict` with masked details, so one person's record cannot be taken over through another's reservation. | `guests/validators.py`, `guests/services.py`, `core/exceptions.py` |
| **Access control and login protection** | JWT authentication with refresh-token rotation, role-based permissions, per-IP login throttling plus a Redis-backed cooldown after repeated failures, whitelisted sort fields and one uniform error format. | `accounts/` |

## Features

**Reservations**
- Create, amend and cancel reservations; assign the physical room at booking time or later (floating reservations)
- Sell by room type while tracking the physical room separately
- Sales channels (agencies) with a default walk-in channel; one main guest plus accompanying guests per reservation
- Returning guests are recognised by national ID or passport number

**Front desk**
- Check-in (the room must be vacant and clean), check-out (the room becomes vacant and dirty) and cancellation
- Night audit that marks no-shows and advances the operational date
- Operations dashboard with eight tabs (Reservations, Arrivals, Checked In, In-House, Departures, Checked Out, Cancelled / No-Show, All), counters, filters, sorting and infinite scroll

**Rooms and housekeeping**
- Room status codes VC, VD, OC, OD and OOO; check-in and check-out update them automatically
- Room rack grouped by floor, showing each room's status and its current or upcoming guest

**Planning**
- Occupancy forecast for any date range, filterable by room type, with an overbooking warning

**Roles**

| Role | Can do |
|---|---|
| Administrator | Everything, including creating and editing rooms and room types |
| Receptionist | Reservations, guests, check-in / check-out, cancellations, night audit, room status changes |
| Housekeeping | View rooms and the rack, change room status |

## Architecture

The backend is organised into domain apps (`accounts`, `rooms`, `guests`, `reservations`) plus a `core` package for settings, pagination and the global error handler. The React single-page app talks to it over a JWT-secured REST API. Inside `reservations`, every request follows the same path:

```mermaid
flowchart TD
    UI["React SPA<br/>TanStack Query · Axios"] -->|"REST + JWT"| V["views.py<br/>HTTP, permissions, serializers"]
    V -->|"GET"| S["selectors.py<br/>read-only queries"]
    V -->|"POST / PATCH"| SV["services.py<br/>business rules, locking, transactions"]
    SV --> GS["guests/services.py<br/>identity resolution"]
    SV --> SN["guest_snapshot.py<br/>per-reservation guest data"]
    S --> DB[("PostgreSQL<br/>models, constraints, ExclusionConstraint")]
    SV --> DB
```

**Reservation lifecycle.** Closed states are terminal, and stay data on closed records is read-only.

```mermaid
stateDiagram-v2
    [*] --> RESERVED
    RESERVED --> IN_HOUSE: check-in
    IN_HOUSE --> CHECKED_OUT: check-out
    RESERVED --> CANCELLED: cancel
    RESERVED --> NO_SHOW: night audit
    CHECKED_OUT --> [*]
    CANCELLED --> [*]
    NO_SHOW --> [*]
```

Check-in requires an assigned room whose status is exactly `VC` and turns it `OC`; check-out turns the room `VD`; the night audit moves `RESERVED` records whose arrival date has passed to `NO_SHOW`.

**Frontend**
- Server state with TanStack Query: infinite scroll, 300 ms debounced filters and a background-refetch indicator
- An Axios interceptor refreshes expired access tokens and returns the user to `/login` if the refresh fails
- `hotelService.js` is the single endpoint-contract layer; components never hard-code URLs
- Route protection through `AuthContext`; Tailwind CSS with a warm paper / ink / brass palette

<details>
<summary><b>Data model</b></summary>

```mermaid
erDiagram
    ROOM_TYPE ||--o{ ROOM : "has"
    ROOM_TYPE ||--o{ RESERVATION : "booked as"
    ROOM |o--o{ RESERVATION : "assigned to"
    AGENCY ||--o{ RESERVATION : "sold via"
    GUEST ||--o{ RESERVATION : "main guest of"
    RESERVATION ||--o{ ACCOMPANYING_GUEST : "includes"
    GUEST ||--o{ ACCOMPANYING_GUEST : "stays as"

    RESERVATION {
        string status "RESERVED, IN_HOUSE, CHECKED_OUT, CANCELLED, NO_SHOW"
        date check_in_date
        date check_out_date
        json guest_snapshot
        decimal total_price
    }
    ROOM {
        string room_number UK
        int floor
        string status "VC, VD, OC, OD, OOO"
    }
    GUEST {
        string tc_no UK
        string passport_no UK
        string first_name
        string last_name
    }
    ACCOMPANYING_GUEST {
        json snapshot
    }
    HOTEL_SETTINGS {
        date system_date
    }
```

- `ROOM` is optional on a reservation: `NULL` means a floating reservation.
- `PROTECT` foreign keys stop a guest, room, room type or agency from being deleted while it is in use; agencies are deactivated instead of deleted.
- `HOTEL_SETTINGS` is a single row that stores the operational date.

</details>

<details>
<summary><b>Project structure</b></summary>

```
hotel-pms-system/
├── docker-compose.yml        # db, redis, backend, frontend
├── .env.example              # environment template
├── docs/
│   └── INSTALLATION.md       # full setup and configuration guide
├── backend/
│   ├── core/                 # settings, root URLs, pagination, global error handler
│   ├── accounts/             # custom User, JWT login, role permissions, login protection
│   ├── rooms/                # room types, rooms, housekeeping status, rack, availability
│   ├── guests/               # guest identity profile, TCKN / passport validation, GuestService
│   └── reservations/         # reservations, agencies, hotel settings, services, selectors, snapshots
└── frontend/
    └── src/
        ├── context/          # AuthContext
        ├── services/         # Axios client (token refresh) and endpoint contract
        ├── hooks/            # TanStack Query hooks
        ├── pages/            # Dashboard, Room Rack, Forecast, Login
        ├── components/       # dashboard, rack, layout, routes
        └── utils/            # formatters, validators, guest-conflict helpers
```

</details>

## Tech stack

| Layer | Technologies |
|---|---|
| Backend | Python 3.11, Django 5.x, Django REST Framework, SimpleJWT, django-cors-headers |
| Database | PostgreSQL 16 (`btree_gist`, `ExclusionConstraint`) |
| Cache and rate limiting | Redis 7 (optional; Django's default cache is used when `REDIS_URL` is empty) |
| Frontend | React 18, Vite 5, React Router 7, TanStack Query 5, Axios, Tailwind CSS 3, Recharts, lucide-react, react-hot-toast |
| Infrastructure | Docker Compose with four services: `db`, `redis`, `backend`, `frontend` |

## Quick start

**Requirement:** Docker with Docker Compose.

```bash
git clone https://github.com/<your-username>/hotel-pms-system.git
cd hotel-pms-system

cp .env.example .env          # review the values, see the installation section below
docker compose up --build     # starts db, redis, backend and frontend
```

In a second terminal, apply the migrations and create the first user:

```bash
docker compose exec backend python manage.py migrate
docker compose exec backend python manage.py createsuperuser
```

| Service | URL |
|---|---|
| Web app | http://localhost:5173 |
| REST API | http://localhost:8000/api/ |
| Django admin | http://localhost:8000/admin/ |

> [!NOTE]
> A fresh installation starts empty. Room types, rooms and at least one agency have to exist before the dashboard has anything to show. The [Installation and Configuration](#installation-and-configuration) section covers configuration, initial data, sample reservations and running without Docker.

**Tests**

```bash
docker compose exec backend python manage.py test
```

The backend includes 46 automated tests for the reservation, guest and room logic (`reservations` 37, `guests` 4, `rooms` 5).

## API overview

<details>
<summary><b>Endpoints</b></summary>

All endpoints live under `/api/` and expect `Authorization: Bearer <access token>` unless noted. List endpoints are paginated with `page` and `page_size` (default 100, maximum 200).

| Area | Endpoint | Purpose |
|---|---|---|
| Auth | `POST token/` | Sign in (throttled); returns access and refresh tokens plus user info |
| | `POST token/refresh/` | Rotate the refresh token and get a new access token |
| | `GET me/` | Current user |
| Rooms | `GET/POST room-types/`, `rooms/` (and `{id}/`) | Room type and room management |
| | `PATCH rooms/{id}/change-status/` | Set VC / VD / OC / OD / OOO |
| | `GET rooms/rack/` | Rooms by floor with current or upcoming guest |
| | `GET rooms/available/?check_in=&check_out=` | Rooms free for a date range (out-of-order rooms excluded) |
| Reservations | `GET reservations/dashboard/` | Tabbed, filtered, sorted and paginated list |
| | `GET reservations/dashboard/counts/` | Tab counters from a single SQL query |
| | `GET reservations/forecast/?start_date=&end_date=&room_type_id=` | Daily occupancy |
| | `GET reservations/system-date/` | Current operational date |
| | `POST reservations/night-audit/` | Run the night audit |
| | `GET/POST reservations/`, `reservations/{id}/` | List, create, read and update |
| | `POST reservations/{id}/check-in/`, `check-out/`, `cancel/` | Stay lifecycle actions |
| | `POST reservations/{id}/accompanying-guests/` | Add an accompanying guest |
| | `PATCH reservations/{id}/guest/` | Edit the main guest's data for this reservation only |
| Guests | `guests/`, `guests/{id}/` | Guest profile management |
| Agencies | `GET/POST agencies/` | Active sales channels, with a case-insensitive duplicate check |

**Permissions.** Reservations, guests and agencies: Receptionist or Administrator. Rooms and room types: any staff role can read, only Administrators can create, edit or delete. Room status changes: any staff role. `token/` and `token/refresh/` are public.

</details>

## Scope and trade-offs

Hotel PMS is a portfolio project with a deliberately focused scope.

- **Focused on the front desk.** It covers the reservation-to-check-out flow of a single property. Billing and payments, channel-manager integrations and Turkey's KBS guest-reporting system are not part of this version.
- **Built for development and demos.** The Docker Compose setup runs Django's development server and the Vite dev server with development-friendly defaults. Production hardening (a production WSGI server, secure cookies and HSTS, secrets management) is out of scope for now.
- **Tokens in `localStorage`.** Access and refresh tokens are stored in the browser's `localStorage` for simplicity; `HttpOnly` cookies would be the stricter choice for a publicly exposed deployment.

## Author

Built by **Zeynel Vardar**: 10 years in hotel operations, now building software for the industry.

<!-- Add your contact links here, for example: LinkedIn · GitHub · email -->

---

## Installation and Configuration

This guide covers everything needed to run Hotel PMS on your own machine.

### 1. Requirements

- **Docker and Docker Compose** (recommended, and the easiest path)
- Without Docker: Python 3.11, Node.js 20 and PostgreSQL 16

The `btree_gist` PostgreSQL extension, which the double-booking constraint depends on, is enabled automatically by a migration.

### 2. Configuration

Copy the environment template and adjust the values:

```bash
cp .env.example .env          # Windows PowerShell: copy .env.example .env
```

| Variable | Purpose | Default |
|---|---|---|
| `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_HOST`, `POSTGRES_PORT` | PostgreSQL connection | set in `.env` |
| `DJANGO_SECRET_KEY` | Django secret key | set your own |
| `DJANGO_DEBUG` | `1` turns debug mode on | `1` |
| `DJANGO_ALLOWED_HOSTS` | Space-separated list of allowed hosts | set in `.env` |
| `CORS_ALLOWED_ORIGINS` | Frontend origins that may call the API | `http://localhost:5173` |
| `TIME_ZONE` | Django time zone | `Europe/Istanbul` |
| `REDIS_URL` | Cache and login-protection backend; if empty, Django's default in-process cache is used | `redis://redis:6379/1` in Compose |
| `LOGIN_THROTTLE_RATE` | Maximum login requests per IP | `5/minute` |
| `LOGIN_MAX_FAILED_ATTEMPTS` | Failed attempts (per IP and username) that trigger the cooldown | `5` |
| `LOGIN_FAILED_WINDOW_SECONDS` | Window in which failed attempts are counted | `900` |
| `LOGIN_COOLDOWN_SECONDS` | Length of the cooldown | `900` |

The last four variables are optional; the defaults above apply when they are not set.

Generate a secret key with:

```bash
python -c "from django.core.management.utils import get_random_secret_key; print(get_random_secret_key())"
```

> [!IMPORTANT]
> Before running the app anywhere other than your own machine: set `DJANGO_DEBUG=0`, use a unique secret key and a strong database password, restrict `DJANGO_ALLOWED_HOSTS` and `CORS_ALLOWED_ORIGINS`, serve everything over HTTPS, and keep `.env` out of version control.

### 3. Start with Docker

```bash
docker compose up --build
```

| Service | Port | Notes |
|---|---|---|
| `frontend` | 5173 | React + Vite dev server |
| `backend` | 8000 | Django REST API (`/api/`) and Django admin (`/admin/`) |
| `db` | 5432 | PostgreSQL 16, published to the host |
| `redis` | 6379 | Redis 7, published to the host |

On the first run, apply the migrations and create a user (in a second terminal):

```bash
docker compose exec backend python manage.py migrate
docker compose exec backend python manage.py createsuperuser
```

Open http://localhost:5173 and sign in with that account. The Django admin at http://localhost:8000/admin/ accepts the same credentials.

Each user has a `role` (`ADMIN`, `RECEPTION` or `HOUSEKEEPING`) that decides what they can do; see the [roles table](#features) above.

### 4. Initial data

A new database is empty. The dashboard, the rack and the forecast need reference data before they show anything useful:

1. **Room types**: name, code, base price, maximum adults and children
2. **Rooms**: room number, floor and room type
3. **At least one active agency** (sales channel)

Room types and rooms are created by an Administrator through the REST API (`POST /api/room-types/`, `POST /api/rooms/`), agencies through `POST /api/agencies/`. Authenticate first with `POST /api/token/` and send the returned access token as `Authorization: Bearer <token>`. Make sure the account you use has the `ADMIN` role.

Guests do not have to be created in advance: they are created or matched by national ID or passport number when a reservation is saved.

### 5. Sample reservations and rooms

Once room types, guests and at least one active agency exist, you can generate sample reservations and room types:

```bash
docker compose exec backend python manage.py seed_reservations --count 300
```

```bash
docker compose exec backend python manage.py seed_rooms
```

### 6. Run the tests

```bash
docker compose exec backend python manage.py test
```

To run the tests of a single app, add its name, for example `manage.py test reservations`.

### 7. Run without Docker

Docker is the supported way to run the project. If you prefer to run the services directly, you need Python 3.11, Node.js 20 and PostgreSQL 16:

1. Create a PostgreSQL database and user, and export the same variables as in `.env` (with `POSTGRES_HOST=localhost`).
2. In `backend/`: install the Python dependencies, then run `python manage.py migrate` and `python manage.py runserver`.
3. In `frontend/`: install the Node dependencies and start the Vite dev server.

The Dockerfiles and `docker-compose.yml` show the exact commands each service uses.

### 8. Useful commands

```bash
docker compose logs -f backend    # follow the backend logs
docker compose down               # stop all services (data is kept)
docker compose down -v            # stop and delete the database volume (fresh start)
```

If a port is already in use (for example a local PostgreSQL on 5432), stop the other process or change the host port mapping in `docker-compose.yml`.
