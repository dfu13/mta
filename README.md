# mta.davidrayfu.com — Live NYC Subway Map & Arrivals

Real-time NYC Subway map, live train locations, user current location, stop departure boards, and saved favorite stops — running 100% client-side on GitHub Pages directly against official MTA GTFS-RT v2 feeds (no API key or backend server required).

## Features

- **Live Train Locations**: Decodes all 8 official MTA v2 Subway GTFS-RT binary protobuf feeds (`1–7`, `A C E`, `B D F M`, `G`, `J Z`, `L`, `N Q R W`, `S`, `SIR`) directly in the browser every 15 seconds with directional arrows and 1-second smooth position interpolation.
- **User Current Location**: Uses browser Geolocation to show your pulsing blue GPS beacon on the map and sort nearby stations by walking distance.
- **Stop Departures View (`/stop/:id`)**: Click any station on the map (or search/favorite card) to open a live arrival board split by Northbound/Uptown and Southbound/Downtown with countdown minutes, exact NYC clock times, per-line filters, free transfers, and active MTA service alerts.
- **Favorite Stops**: Star any station to persist it in `localStorage`, highlight it on the map with a gold ring, and monitor live approaching trains in the Favorites tab.

## Development

```bash
npm install
npm run dev
```

## Build & Deployment

Pushing to `main` automatically builds and deploys to `https://mta.davidrayfu.com` via GitHub Actions (`.github/workflows/deploy.yml`) and GitHub Pages (`public/CNAME`).
