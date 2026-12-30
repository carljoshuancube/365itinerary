-- An enquiry may have no group size yet: the app stores that as 0.
alter table enquiries drop constraint if exists enquiries_size_check;
alter table enquiries add constraint enquiries_size_check check(size>=0);
