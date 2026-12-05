# TallyBridge design guide

Owner decision D29: **Apple-style, minimalist, light theme** for the desktop and mobile apps.

## Principles

1. **Content first.** Numbers, names and statuses are the interface. No decoration that doesn't
   carry information.
2. **Quiet by default, loud when it matters.** Neutral greys and white space everywhere; colour only
   for one accent and for status (approval needed, failed, verified).
3. **One primary action per screen.** In the Approval Centre: _Approve_ or _Reject_, nothing else
   competing.
4. **Clarity over density, but no wasted screens.** Grouped lists and generous spacing, like iOS
   Settings and macOS System Settings.
5. **Plain words.** "Waiting for approval", "Posted to Tally", "Tally isn't reachable": no codes or
   jargon in the UI.
6. **Accessible.** WCAG AA contrast, 44 pt minimum touch targets, keyboard navigation on desktop,
   Dynamic Type on iOS.

## Colour (light theme only, for now)

| Token           | Value                           | Use                                                  |
| --------------- | ------------------------------- | ---------------------------------------------------- |
| `bg`            | `#FFFFFF`                       | Main surfaces                                        |
| `bgGrouped`     | `#F5F5F7`                       | Window background behind grouped cards and lists     |
| `fill`          | `#E8E8ED`                       | Controls, segmented control track, hovers            |
| `separator`     | `#D2D2D7`                       | Hairlines between rows                               |
| `text`          | `#1D1D1F`                       | Primary text                                         |
| `textSecondary` | `#6E6E73`                       | Secondary text, labels                               |
| `textTertiary`  | `#86868B`                       | Placeholders, timestamps                             |
| `accent`        | `#0071E3`                       | The single accent: primary buttons, links, selection |
| `success`       | `#1F8A3B` text / `#E8F5EC` fill | Posted & verified, online                            |
| `warning`       | `#B25E00` text / `#FFF4E5` fill | Waiting for approval, pending                        |
| `danger`        | `#D70015` text / `#FDECEE` fill | Failed, rejected, delete                             |

Status colours are always paired with a word (and icon), never colour alone.

## Typography

- **Apple platforms:** the system font (SF Pro), via the platform's default.
- **Windows and Android:** **Inter**, the closest open alternative. SF Pro's licence only covers Apple
  platforms, so it can't ship in the Windows or Android apps.
- Numbers use tabular figures so amounts line up.

| Style       | Size / line / weight                        | Use                                           |
| ----------- | ------------------------------------------- | --------------------------------------------- |
| Large title | 34 / 41 / 700                               | Screen titles on mobile ("Approvals")         |
| Title 1     | 28 / 34 / 700                               | Desktop page titles                           |
| Title 2     | 22 / 28 / 600                               | Section headers, big numbers on the dashboard |
| Headline    | 17 / 22 / 600                               | Row titles, party names                       |
| Body        | 15 / 20 / 400 desktop, 17 / 22 / 400 mobile | Everything else                               |
| Footnote    | 13 / 18 / 400                               | Secondary details, timestamps                 |
| Caption     | 12 / 16 / 500, +0.2 letter-spacing          | Labels, status pills                          |

## Layout and shape

- 4-pt spacing grid; common steps 8, 12, 16, 24, 32.
- Radii: cards and grouped lists 12; buttons 10 (pill for primary on mobile); inputs 8.
- Shadows: almost none. Cards sit on `bgGrouped` without borders; floating sheets get one soft shadow.
- **Desktop:** left sidebar (Dashboard, Approvals, Activity, Users, Permissions, Devices, Settings) on
  a translucent light background; content in a centred column of up to 1,100 px.
- **Mobile:** tab bar (Dashboard, Approvals, Activity, Settings); large titles that collapse on
  scroll; approvals open as a sheet with _Approve_ / _Reject_ at the bottom.

## Icons and motion

- Thin, rounded line icons (Lucide on Windows/Android; SF Symbols where Apple's licence allows, i.e.
  on iOS). One icon size per context (16 desktop rows, 22 mobile tabs).
- Motion is functional and short (150–250 ms ease-out): sheets sliding up, rows appearing, status
  changing. Respect "reduce motion".

## Key screens

- **Setup wizard:** one step per screen, a progress indicator, a big green check when each test
  passes (Tally found, company confirmed, port 9000 private, Claude connected).
- **Dashboard:** agent and Tally status at the top as two quiet status rows; then four numbers
  (requests today, posted, waiting for approval, failed); then recent activity as a grouped list.
- **Approval Centre:** list of pending requests (who, what, amount, how long ago). Detail view shows
  before → after with changed fields highlighted, the warnings box, the approver's code field and the
  two actions.
- **Activity:** search field, filter chips (status, user, operation, date), grouped list by day; a row
  opens the full record.
