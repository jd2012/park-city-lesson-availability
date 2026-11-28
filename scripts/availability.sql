CREATE TABLE IF NOT EXISTS availability_reports (
    base TEXT PRIMARY KEY CHECK (base IN ('canyons', 'mountain')),
    report TEXT NOT NULL
);
