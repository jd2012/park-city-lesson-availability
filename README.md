# Park City Private Lesson Availability

The calendar displays aggregate ski and snowboard availability by village. On Cloudflare Pages, visitors can select a village and publish a Ski School Summary CSV through the calendar. The latest valid upload replaces that village's report. The original file and filename are discarded.

## Cloudflare Pages setup

Connect this repository with the Git integration. Use `main` as the production branch, select no framework, set the build command to `sh scripts/build_cloudflare.sh`, and set the output directory to `dist`.

Create a D1 database, apply `scripts/availability.sql`, and add it to the Pages project as the production D1 binding `AVAILABILITY_DB`. Redeploy after adding the binding. Add `afp.jd2012.work` under Custom domains.

The build imports committed reports as baseline data. Live uploads take precedence for their own base. GitHub Pages can serve the baseline calendar during setup.
