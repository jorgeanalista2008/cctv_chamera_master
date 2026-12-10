ALTER TABLE "TrafficAlert" ADD CONSTRAINT "TrafficAlert_eventId_fkey"
    FOREIGN KEY ("eventId") REFERENCES "TrafficEvent"("event_id") ON DELETE CASCADE ON UPDATE CASCADE;
