-- True Travel has merged into Iventure and is removed from SkyBook.
--
-- Its bookings move to Iventure, so reports, filters and documents show one
-- brand. References (TT-...) and invoice numbers (TTN...) are left as issued,
-- since guests hold them. metadata.former_brand records the move; to undo it:
--
--   update public.bookings
--   set brand_code = 'true-travel', metadata = metadata - 'former_brand'
--   where metadata->>'former_brand' = 'true-travel';
--
-- The brand row stays (old rows still reference it) but is switched off.
-- The True Travel website keeps sending bookings until it closes; booking-api
-- books each one as Iventure (metadata.site_brand = 'true-travel').
-- Its coupons, reviews and tour memories are left as they are, because that
-- site still uses them. Safe to run twice.

update public.bookings
set brand_code = 'iventure',
    metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object('former_brand', 'true-travel')
where brand_code = 'true-travel';

update public.brands
set is_active = false,
    metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object('retired', true, 'merged_into', 'iventure', 'retired_on', '2026-12-14')
where code = 'true-travel';
