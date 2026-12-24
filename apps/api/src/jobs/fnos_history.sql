-- A cancelled import may still have committed jobs. Keep the live queue
-- independent of the number of old manifests.
WITH active AS MATERIALIZED (
    SELECT DISTINCT i.fnos_task task FROM jobs j CROSS JOIN assets a ON a.id=j.asset
    JOIN imports i ON i.id=a.batch
    WHERE j.state!='done' AND a.owner=?1 AND i.fnos_task IS NOT NULL
    UNION SELECT fnos_task FROM imports WHERE owner=?1 AND state='open' AND fnos_task IS NOT NULL
), history AS MATERIALIZED (
    SELECT id FROM fnos_tasks
    WHERE owner=?1 AND retired=0 AND state IN ('done','cancelled')
      AND id NOT IN (SELECT task FROM active)
    ORDER BY created DESC,rowid DESC LIMIT ?2 OFFSET ?3
)
