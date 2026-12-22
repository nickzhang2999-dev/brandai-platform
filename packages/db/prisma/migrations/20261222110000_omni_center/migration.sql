-- Leave existing installations and their deployment limits unchanged until an admin saves preferences.
ALTER TABLE "AppSetting" ADD COLUMN "omniPolicy" JSONB;
