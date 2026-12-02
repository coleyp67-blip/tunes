-- supabase-setup.sql — run this once in your Supabase project
-- (left menu: SQL Editor → New query → paste all of this → Run).
--
-- It makes a private "clips" storage folder where each person can only
-- see, save and delete their OWN clips (in a folder named after their account).

-- The storage bucket. Private, max 50 MB per clip (the free plan's limit), video/audio only.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('clips', 'clips', false, 52428800, array['video/mp4', 'audio/mp4'])
on conflict (id) do update
  set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- Rules: you can only touch files inside the folder with your own account id.
drop policy if exists "bleeper: see own clips" on storage.objects;
create policy "bleeper: see own clips" on storage.objects for select to authenticated
  using (bucket_id = 'clips' and (storage.foldername(name))[1] = (select auth.uid()::text));

drop policy if exists "bleeper: save own clips" on storage.objects;
create policy "bleeper: save own clips" on storage.objects for insert to authenticated
  with check (bucket_id = 'clips' and (storage.foldername(name))[1] = (select auth.uid()::text));

drop policy if exists "bleeper: delete own clips" on storage.objects;
create policy "bleeper: delete own clips" on storage.objects for delete to authenticated
  using (bucket_id = 'clips' and (storage.foldername(name))[1] = (select auth.uid()::text));
