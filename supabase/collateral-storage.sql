insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'collateral-photos',
  'collateral-photos',
  false,
  2097152,
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Collateral owners can inspect uploads" on storage.objects;
create policy "Collateral owners can inspect uploads"
on storage.objects
for select
to authenticated
using (
  bucket_id = 'collateral-photos'
  and (storage.foldername(name))[1] = (select auth.uid()::text)
);

drop policy if exists "Collateral owners can upload files" on storage.objects;
create policy "Collateral owners can upload files"
on storage.objects
for insert
to authenticated
with check (
  bucket_id = 'collateral-photos'
  and (storage.foldername(name))[1] = (select auth.uid()::text)
);

drop policy if exists "Collateral owners can remove uploads" on storage.objects;
create policy "Collateral owners can remove uploads"
on storage.objects
for delete
to authenticated
using (
  bucket_id = 'collateral-photos'
  and (storage.foldername(name))[1] = (select auth.uid()::text)
);
