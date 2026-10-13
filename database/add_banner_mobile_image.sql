-- Add a separate mobile image to homepage banners (image_url stays the web/desktop image)
ALTER TABLE public.homepage_banners
ADD COLUMN IF NOT EXISTS mobile_image_url VARCHAR(500);
