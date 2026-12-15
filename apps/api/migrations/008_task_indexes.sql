-- Skip completed records on the live task dashboard and event stream.
CREATE INDEX active_jobs ON jobs(asset,state,progress) WHERE state!='done';
CREATE INDEX open_imports ON imports(owner,created DESC,id) WHERE state='open';
CREATE INDEX unfinished_covers ON cover_analysis(thumb,phase) WHERE phase!='ready';
PRAGMA user_version=8;
