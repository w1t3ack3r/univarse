-- Spec 0050 Q17, C3: an institution's IT Admin or Registrar changes its colour and logo. The tenant API's role may add an
-- institution's branding row and change these columns of it, and nothing else: never delete a row, never move one to
-- another institution. It reads who changed it last only to put that back when a change is undone (C2). Expand only.
BEGIN;
GRANT INSERT (tenant_id, primary_color, logo, logo_mime, logo_sha256, updated_by, updated_at) ON public.tenant_branding TO univarse_app_platform;
GRANT UPDATE (primary_color, logo, logo_mime, logo_sha256, updated_by, updated_at) ON public.tenant_branding TO univarse_app_platform;
GRANT SELECT (updated_by) ON public.tenant_branding TO univarse_app_platform;
COMMIT;
