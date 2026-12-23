# Telemetry

Nervura collects nothing. It has no telemetry service, and with no endpoint configured the inherited
telemetry code stays off, even with `CODEGRAPH_TELEMETRY=1`.

If you run your own collector, `CODEGRAPH_TELEMETRY_ENDPOINT=<url>` turns the inherited usage counts on
and sends them there. `DO_NOT_TRACK=1` and `CODEGRAPH_TELEMETRY=0` still switch them off.

The update check is off too. `CODEGRAPH_UPDATE_CHECK=1` turns it on; it asks GitHub for the latest
Nervura release and sends nothing about you.
