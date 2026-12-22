-- YL-052a: one line of catalog state, read by apply-empty-target.sql after every step (variables: schema, step). Reads no row.
SELECT concat_ws(' ', rpad(:'step', 34), 'tables', count(*) FILTER (WHERE c.relkind = 'r'), 'columns', coalesce(sum(c.relnatts) FILTER (WHERE c.relkind = 'r'), 0),
         'forced', count(*) FILTER (WHERE c.relforcerowsecurity), 'views', count(*) FILTER (WHERE c.relkind = 'v'),
         'functions', (SELECT count(*) FROM pg_catalog.pg_proc WHERE pronamespace = :'schema'::regnamespace),
         'row-rules', (SELECT count(*) FROM pg_catalog.pg_policy p JOIN pg_catalog.pg_class t ON t.oid = p.polrelid WHERE t.relnamespace = :'schema'::regnamespace),
         'constraints', (SELECT count(*) FROM pg_catalog.pg_constraint WHERE connamespace = :'schema'::regnamespace AND contype <> 'n'))
  FROM pg_catalog.pg_class c WHERE c.relnamespace = :'schema'::regnamespace;
