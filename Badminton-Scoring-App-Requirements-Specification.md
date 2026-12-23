# Badminton Scoring App: Requirements Specification

**Date:** Dec 14, 2026
**Author:** Pravin

---

## Overview and Scope

One app runs a badminton tournament from player upload to champion, with live referee scoring. Each format is a separate event with its own entries, pools, fixtures, rules, standings and knockout bracket.

### Tournament Flow for One Event

```
Upload entries → Create pools → Generate fixtures → Assign court/time/referee → Score matches → Update standings → Fill knockout bracket → Score knockout matches → Champion
```

Knockout matches go through the same assign and score steps as pool matches.

### In Scope
- Men's Singles, Women's Singles, Men's Doubles, Women's Doubles, Mixed Doubles and Team events (x men + y women)
- Uploads
- Pools and knockouts
- Line-ups
- Scoring
- Results
- Web, Android and iOS apps

### Out of Scope
- Player auction and purse management (not planned)
- Payments
- Video streaming
- Swiss and double-elimination draws (not in version 1)
- Teams formed elsewhere are entered through the team upload

---

## Roles and Permissions

| Role | Can do |
|------|--------|
| **Organiser (admin)** | Set up events and rules, upload entries, build pools and fixtures, assign referees and courts, correct results |
| **Team captain** | View the squad, prepare and submit their own line-up; sees opponent names only when a match is created |
| **Referee** | Open assigned matches, record the toss, score, report walkovers and retirements, confirm results; sees player names only for created matches |
| **Viewer** | See live scores, schedules, standings, brackets and statistics by pool, team and player (read only) |

---

## Terminology

| Term | Meaning |
|------|---------|
| **Event** | One format, tracked on its own |
| **Entry** | A player, a pair or a team taking part in an event |
| **Match** | One singles or doubles contest, made of one or more games |
| **Tie** | A team versus team contest made of several matches |

---

## Tournament Setup, Players and Uploads

### Functional Requirements

| ID | Requirement |
|----|-------------|
| **FR-01** | Create a tournament with name, venue, dates, courts and time zone. |
| **FR-02** | Add any number of events. Each has a type (singles, doubles, mixed doubles or team), and several can share a type. |
| **FR-03** | Keep a single player master so one person can enter several events without duplicate records. |
| **FR-04** | Every event has an upload option (CSV) with a downloadable template, plus manual add and edit. |
| **FR-05** | Show a preview with row-level errors before import. The organiser imports valid rows only, or cancels. |
| **FR-06** | Re-uploading updates matching records by ID. It never deletes an entry that already has a scheduled match. |
| **FR-50** | Define each event's category: name, type, gender (male, female or open) and optional minimum and maximum age. |
| **FR-51** | Age is completed years on a cut-off date (default: tournament start). Entries outside an event's age or gender limits are rejected. |
| **FR-52** | Several events can be started and run at the same time, sharing courts and referees. Each moves on its own through Draft, Running and Completed. |

### Sample Events in One Tournament

| Event | Type | Gender | Age |
|-------|------|--------|-----|
| Men's Singles | Singles | Male | No limit |
| Mixed Doubles | Mixed doubles | One male, one female | No limit |
| Kids Singles (below 8) | Singles | Open | Up to 7 |
| Boys Singles (8 to 12) | Singles | Male | 8 to 12 |
| Girls Singles (12 to 16) | Singles | Female | 12 to 16 |
| Team | Team | Set by squad rules | No limit |

### Upload Format Specifications

#### Player Master
| Required columns | Optional | Rejected when |
|-------------------|----------|----------------|
| player_id, name, gender | date_of_birth (required for age-limited events), gender, phone, email, club | Duplicate ID, missing |

#### Men's/Women's Singles (MS / WS)
| Required columns | Optional | Rejected when |
|-------------------|----------|----------------|
| player_id, seed | Unknown ID, wrong gender, entered twice |

#### Men's/Women's Doubles (MD / WD)
| Required columns | Optional | Rejected when |
|-------------------|----------|----------------|
| player1_id, player2_id | pair_name, seed | Same player twice, wrong gender, player already paired in this event |

#### Mixed Doubles (XD)
| Required columns | Optional | Rejected when |
|-------------------|----------|----------------|
| male_player_id, female_player_id | pair_name, seed | Genders do not match the columns, player already paired |

#### Team
| Required columns | Optional | Rejected when |
|-------------------|----------|----------------|
| team_name, player_id, role (captain or player) | seed | Squad size or gender count wrong, no captain, player in two teams |

#### Sample Team Upload
```csv
team_name,player_id,role,seed
Smashers,P001,captain,1
Smashers,P014,player,1
Smashers,P022,player,1
```

---

## Pools, Fixtures, Qualification and Knockouts

Each event runs a pool stage, then a knockout sized by the number of qualifiers. The Final is always played.

### Functional Requirements

| ID | Requirement |
|----|-------------|
| **FR-07** | Define any number of pools per event. Allocate entries by drag and drop, random draw, or seeded snake draw. |
| **FR-08** | Generate round-robin fixtures per pool: n × (n − 1) / 2 matches or ties for n entries. |
| **FR-09** | Assign court, time and referee. Warn when a player is booked in two places or has less than the minimum rest (default 15 minutes), across all events. |
| **FR-10** | Set qualifiers per pool (default top 2), plus optional best next-placed entries across pools. |
| **FR-11** | Update standings as soon as a result is confirmed. |
| **FR-12** | Lock pool membership once the first match starts. Later changes need an organiser override with a reason. |
| **FR-13** | Fill the knockout bracket from standings. The organiser reviews it before publishing. |

### Ranking Within a Pool (order is configurable)

1. Matches won (ties won in team events)
2. Head-to-head result, when exactly two entries are level
3. Match difference (team events only)
4. Game difference
5. Point difference
6. Draw of lots, recorded by the organiser

When pools differ in size, compare entries across pools by per-match averages.

### Knockout Structure

| Qualifiers | Quarterfinals | Semifinals | Final | Byes |
|------------|---------------|------------|-------|------|
| 2 | None | None | 1 | None |
| 3 or 4 | None | Up to 2 | 1 | Top seed when 3 |
| 5 to 8 | Up to 4 | 2 | 1 | Top seeds when 5 to 7 |

Cross pools by default: with two pools, A1 plays B2 and B1 plays A2.
Keep entries from the same pool apart for as long as the bracket allows.
A third-place match is optional and off by default.

Winners advance automatically. Walkover, retirement, disqualification and forfeit all produce a winner and are labelled in results.

---

## Team Events

A team event has a configurable squad (x men + y women) and tie template. The default follows the DPS Badminton Tournament rulebook: 5 men + 2 women, 7 matches, first to 4 wins.

### Default Tie Template

| Order | Match slot | Players needed |
|-------|-------------|----------------|
| 1 | Women's Singles 1 | 1 woman |
| 2 | Men's Singles 1 | 1 man |
| 3 | Men's Singles 2 | 1 man |
| 4 | Women's Doubles 1 | 2 women |
| 5 | Men's Doubles 1 | 2 men |
| 6 | Men's Doubles 2 | 2 men |
| 7 | Mixed Doubles 1 | 1 man + 1 woman |

The organiser can add, remove or reorder slots (Men's Singles 3, Mixed Doubles 2 and so on).

### Line-up Constraints

| Constraint | Default | Configurable |
|------------|---------|--------------|
| Maximum matches per player in a tie | 2 | Yes |
| Minimum matches per player in a tie | 1 | Yes |
| Singles matches per player | 1 | Yes |
| Times the same pair can play in a tie | 1 | Yes |
| Player gender must match the slot | On | No |
| Same player twice in one match | Blocked | No |
| Back-to-back matches for a player | Warning only | Off, warn or block |

### Functional Requirements

| ID | Requirement |
|----|-------------|
| **FR-14** | Each team keeps a squad and an optional default plan (who usually plays each slot) that pre-fills new line-ups. |
| **FR-15** | For every tie, assign the two teams, generate the match slots, then assign players to each match. |
| **FR-16** | Validate constraints while the captain picks, and name each broken rule. Invalid line-ups cannot be submitted. |
| **FR-17** | Line-ups are due 15 minutes before the tie. A line-up is confidential: only that team's captain can see it. The opposing captain, organiser, referee and public cannot. |
| **FR-18** | After lock, a change needs organiser approval and a reason. The captain makes the change, so no one else sees the line-up. Constraints are re-checked. |
| **FR-19** | On saving a tie template, check that the squad can satisfy it. Slots per gender must lie between players × minimum and players × maximum. |
| **FR-20** | The organiser decides, per event or tie, whether to play all matches after a team reaches the winning count. The default is to play all. If play stops early, the minimum-match rule applies to the submitted line-up. |
| **FR-36** | If injury makes a legal line-up impossible, the organiser can approve a replacement: a registered player of the same gender who is not in another team in that event. The reason is logged. |
| **FR-37** | The replacement takes over the injured player's unplayed matches, and constraints are re-checked. Played results stand. An injury during a match ends that match as Retired. |
| **FR-38** | If no replacement is possible, the matches that cannot be legally filled are forfeited to the opponent. The other matches are played, and the tie is decided on all results. |
| **FR-46** | Before a match is created, others see only its category (for example MS1) and whether each line-up has been submitted. |
| **FR-47** | The organiser or assigned referee taps Create match, which moves it to Ready and reveals both sides' players for that match only. This needs a network connection. |
| **FR-48** | The referee sees details of created, started and completed matches, never the full line-up. Matches that are never played stay hidden. |
| **FR-49** | Line-ups and default plans are encrypted in storage. The server never sends hidden names to other users' devices, exports or logs. |

With the default template, women fill 4 slots, so both women must play twice. One injury therefore needs a replacement (FR-36) or leads to forfeited matches (FR-38).

Valid sample line-up (M = man, W = woman): WS1 W1 · MS1 M1 · MS2 M2 · WD1 W1 + W2 · MD1 M3 + M4 · MD2 M4 + M5 · XD1 M1 + W2.

---

## Match Assignment and Referee Scoring

The referee picks a match, records the toss and taps the rally winner. The app works out score, server, game and match winner.

### Match States

```
Scheduled → Players assigned → Ready → In progress (locked to one referee) → Completed → Confirmed
```

A match in progress can be Suspended and resumed. It can also end as Walkover, Retired, Disqualified or Forfeited.

### Functional Requirements

| ID | Requirement |
|----|-------------|
| **FR-21** | Assign players or pairs to every match. Knockout slots show placeholders such as "Winner of QF1" until decided. |
| **FR-22** | The referee selects Event → Pool or stage → Team tie (team events) → Match, or opens "My matches". |
| **FR-23** | Before play, record toss winner, ends, first server and first receiver. |
| **FR-24** | Show two large point buttons, the score, games won, server and service court. |
| **FR-25** | Apply service rotation: an even server score serves from the right court, odd from the left. In doubles, partners swap courts only when their side wins a point on its own serve. |
| **FR-26** | Prompt for intervals, change of ends and game end, based on the active rule set. |
| **FR-27** | Undo any number of rallies, back to the start of the match. |
| **FR-28** | Record faults and cards, injury timeouts, shuttle changes, retirement and walkover. |
| **FR-29** | Decide winner and loser from the rules. The referee confirms before standings and brackets update. |
| **FR-30** | Store every rally with a timestamp. Corrections after confirmation are organiser only and logged. |
| **FR-31** | Keep scoring without a network and sync on reconnect. |
| **FR-53** | Any referee can start a Ready match. Starting claims it: that referee becomes the match's scorer and the match is locked to them. |
| **FR-54** | Other referees see a started match as locked, with the scorer's name, and can only watch. The server rejects their start and score requests. |
| **FR-55** | The lock holds until the match is confirmed. The scorer can hand it to another referee, or the organiser can release it. Each change is logged. |
| **FR-56** | Every point is saved as it is scored, and the live board and match page update within 2 seconds. A referee can score several matches only by finishing or handing over one first, unless the organiser allows more. |
| **FR-57** | If the scorer's device goes offline, the lock stays and play continues on the device. When it reconnects, the queued points are saved in order. |
| **FR-58** | Viewers need no sign-in. They can follow live scores, pool by pool, team by team and player by player, with statistics that update as each point is scored. |
| **FR-59** | The live board lists every running match with court, score, games won and server. Viewers can filter by event, pool, team, player or court, and can follow a player or team to see only their matches. |
| **FR-60** | Calculate all statistics from confirmed results and live scores. Nothing is typed in by hand. |
| **FR-61** | Statistics never reveal a hidden line-up (FR-46 to FR-49). A player appears in team pages only after one of their matches is created, and a player with no created match shows no statistics. |
| **FR-62** | Viewers can export any statistics table to CSV or print it. Exports contain only what the viewer can see. |

### Viewer Statistics

| View | What it shows |
|------|---------------|
| **Pool** | Standings with played, won, lost, games and points for and against; fixtures and results; who has qualified |
| **Team** | Tie results, matches won and lost by category (MS, WS, MD, WD, XD), and the team's created matches with their players |
| **Player** | Matches played, won and lost; games and points won and lost; points per game; longest winning streak; match history |
| **Pair** | The same figures for each doubles pair |
| **Event** | Leaders by wins, and the bracket with progress to the Final |
| **Match** | Score by game, point-by-point progress, current streak, longest run of points, and time played |

Statistics for a match in progress include the points played so far and are marked live.

---

## Scoring Rules

The default preset follows the match date, because the Badminton World Federation (BWF) standard changes from 3×21 to 3×15 on 4 January 2027 (BWF). Team events use the same BWF default. The organiser can change it for any tournament, event, stage or match slot.

### Rule Presets

| Setting | BWF 3×15 (default from 4 Jan 2027) | BWF 3×21 (default until 3 Jan 2027) | DPS rulebook |
|---------|-----------------------------------|-------------------------------------|--------------|
| Games | Best of 3 | Best of 3 | 1 |
| Points per game | 15 | 21 | 21 |
| Deuce (win by 2) | On, from 14-all | On, from 20-all | Off |
| Point cap | 21 | 30 | 21 |
| Mid-game interval (60 s) | Leader reaches 8 | Leader reaches 11 | Off |
| Break between games | 120 s | 120 s | None |
| Change ends | Each game, and at 8 in game 3 | Each game, and at 11 in game 3 | At 11 |

Interval and change-of-ends values for the DPS preset are proposed; the rulebook does not state them.

### Functional Requirements

| ID | Requirement |
|----|-------------|
| **FR-32** | Offer the three presets plus Custom: games (1, 3 or 5), target points, deuce on or off, cap, intervals, change of ends. |
| **FR-33** | Set rules at tournament level, with overrides per event, stage (for example the Final) or match slot. The most specific wins. |
| **FR-34** | Freeze a match's rules when it starts. Later rule changes affect only matches not yet started. |
| **FR-35** | Every point is rally scoring. The side that wins a game serves first in the next. |

### Winner Logic

- **Deuce on:** A game is won at the target with a 2-point lead, or on reaching the cap.
- **Deuce off:** The first side to the target wins (golden point).
- A match is won by the first side to take (number of games + 1) / 2 games.
- A tie is won by the side with the most matches. With an even number of matches, the organiser sets a tie-breaker: games, then points, then a deciding match.

---

## Screens and Quality Requirements

| Screen | Used by | Main actions |
|--------|---------|--------------|
| Tournament setup | Organiser | Events, courts, rule presets, roles |
| Players and uploads | Organiser | Templates, upload, preview, edit |
| Pools and draw | Organiser | Create pools, allocate, set qualifiers |
| Fixtures and schedule | Organiser | Generate, assign court, time, referee |
| Squad and line-up | Captain (organiser: squad only) | Default plan, per-tie line-up |
| My matches | Referee | Pick match, toss, start |
| Scoring console | Referee | Points, undo, incidents, confirm |
| Live board | Everyone | Live scores by court, with filters and follow |
| Standings and bracket | Everyone | Per event; statistics by pool, team and player; export to PDF or CSV |

### Quality Requirements (targets are proposed)

- One installable web app (PWA) serves web, Android and iOS, with one sign-in and the same data. All roles can use any of the three; the scoring console works offline on phone or tablet.
- A point registers on screen within 0.2 s and reaches the live board within 2 s when online.
- No rally is lost if the app or browser closes, the battery dies or the network drops.
- Role-based sign-in; public pages show names only, never phone, email or date of birth.
- Capacity: 500 players, 8 courts, 200 viewers at once.

---

## Technology and Data Storage

The app is a light, pure vanilla JavaScript application that keeps all data in JSON files. No framework, database or build step is used.

### Technology Stack

| Layer | Choice |
|-------|--------|
| Screens | HTML, CSS and vanilla JavaScript modules |
| Android and iOS | The same app installed from the browser (PWA), not published to app stores |
| Server | Node.js using built-in modules only; it is the only writer of the JSON files |
| Live scores | Server-Sent Events |
| Offline scoring | Service worker plus on-device queue, synced to the server on reconnect |
| Exports | CSV download; PDF through the browser's print function |

### Entity Relationships

Arrows run from a record to the records that refer to it by ID. Ties and matches also refer to entries.

### Data Files

| File in data/ | Key fields (references in bold) |
|---------------|--------------------------------|
| tournaments.json | id, name, venue, dates, courts |
| rule-sets.json | id, games, points, deuce, cap, intervals |
| players.json | id, **tournamentId**, name, gender, date of birth |
| events.json | id, **tournamentId**, **ruleSetId**, type, gender, age limits, status, tie template, constraints |
| entries.json | id, **eventId**, playerIds, captainId, seed |
| pools.json | id, **eventId**, entryIds, qualifier count |
| ties.json | id, **eventId**, **poolId**, **entryAId**, **entryBId**, stage |
| matches.json | id, **eventId**, **poolId**, **tieId**, sides with playerIds, refereeId, **ruleSetId**, state, winner |
| rallies/{matchId}.json | matchId, games, rallies |
| users.json | id, role, playerId, password hash |
| audit-log.json | userId, entity, entityId, reason, time |
| lineups.json | id, **tieId**, **entryId**, players by slot (encrypted), submitted time |

### Sample Match Record

```json
{
  "id": "M-0012",
  "eventId": "E-TEAM",
  "poolId": "PL-A",
  "tieId": "T-0003",
  "slot": "MD1",
  "sideA": { "entryId": "EN-01", "playerIds": ["P003", "P004"] },
  "sideB": { "entryId": "EN-02", "playerIds": ["P019", "P021"] },
  "ruleSetId": "RS-BWF-3x15",
  "refereeId": "U-05",
  "state": "Ready",
  "winner": null
}
```

### Functional Requirements

| ID | Requirement |
|----|-------------|
| **FR-39** | Every record has a unique ID that never changes or gets reused. |
| **FR-40** | The server checks that every referenced ID exists before saving. |
| **FR-41** | A record that others refer to cannot be deleted. The app lists what refers to it. |
| **FR-42** | Save each file safely: write a temporary file, then rename it over the old one. |
| **FR-43** | Queue writes so two requests never change a file at once. Changes spanning files all succeed or are rolled back. |
| **FR-44** | Calculate standings from match results instead of storing them. |
| **FR-45** | Back up the data folder daily and before each bulk upload. Each file carries a schema version. |

---

## Acceptance Criteria

| Test | Given | Expected |
|------|-------|----------|
| AC-01 | 3×21, score 20-20, side A wins two rallies | A wins the game 22-20 |
| AC-02 | 3×21, score 29-29 | Next point wins, 30-29 |
| AC-03 | 3×15, score 14-14, A wins one rally | Game continues at 15-14 |
| AC-04 | 3×15, score 20-20 | Next point wins, 21-20 |
| AC-05 | DPS preset, score 20-20 | Next point wins, 21-20 |
| AC-06 | Best of 3, A takes games 1 and 2 | Match ends; no game 3 |
| AC-07 | Same man picked for MS1 and MS2 | Line-up blocked with the rule named |
| AC-08 | Same pair picked for MD1 and MD2 | Line-up blocked |
| AC-09 | One squad member left out of the line-up | Line-up blocked |
| AC-10 | Upload a female player into Men's Singles | Row rejected in preview |
| AC-11 | Network drops for 5 minutes during a match | Scoring continues and syncs without loss |
| AC-12 | Last pool match confirmed | Standings update and bracket is ready for review |
| AC-13 | Injured player, eligible replacement approved | Unplayed matches move to the replacement; reason logged |
| AC-14 | Injured player, no eligible replacement | Unfillable matches forfeited to the opponent; tie continues |
| AC-15 | Start a match on Android, iOS and web | Same rules and scores on all three |
| AC-16 | Delete a player who has a scheduled match | Blocked, with the referring records listed |
| AC-17 | Server stops during a save | On restart all files are valid JSON and references resolve |
| AC-18 | Organiser sets stop at winning count; a team wins its 4th match | Tie closes; remaining matches marked not played |
| AC-19 | Referee opens a tie before any match is created | Categories shown, no player names |
| AC-20 | Captain, referee or organiser requests a hidden line-up directly from the server | Refused, unless it is the captain's own team |
| AC-21 | MS1 is created | Only the MS1 players appear; other slots stay hidden |
| AC-22 | Men's Singles, Kids Singles and Team events are all running | Matches from each can be scored at once, with separate standings |
| AC-23 | A player aged 13 is added to Boys Singles (8 to 12) | Entry rejected with the age limit shown |
| AC-24 | Referee 1 starts a match, then referee 2 tries to start or score it | Refused; referee 2 sees it locked to referee 1 and can watch |
| AC-25 | Two referees tap Start on the same match at nearly the same moment | Exactly one succeeds; the other is told it is taken |
| AC-26 | Referee scores a point | Score updates for viewers within 2 seconds and survives a restart |
| AC-27 | A viewer filters the live board by Pool A | Only running Pool A matches appear, with current scores |
| AC-28 | A match is confirmed | Pool, team and player statistics update without a refresh |
| AC-29 | A viewer opens a team page before its line-up matches are created | Results shown; no hidden player names or statistics |
