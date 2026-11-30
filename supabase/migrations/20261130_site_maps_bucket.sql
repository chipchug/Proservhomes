-- Commercial proposal form: site map uploads
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('site-maps','site-maps', true, 15728640, array['application/pdf','image/jpeg','image/png','image/heic','image/webp'])
on conflict (id) do nothing;

drop policy if exists "Anyone can upload site maps" on storage.objects;
create policy "Anyone can upload site maps"
  on storage.objects for insert to anon, authenticated
  with check (bucket_id = 'site-maps');
