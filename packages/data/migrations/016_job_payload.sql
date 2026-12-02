-- Machine payload for a job: the human instruction stays human, the deck id
-- and friends ride in a field nobody displays.
alter table job add column payload text not null default '';
