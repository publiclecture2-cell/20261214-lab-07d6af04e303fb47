CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    data TEXT NOT NULL,
    version INTEGER NOT NULL,
    updated INTEGER NOT NULL
);
