# ExamPrep AI – deploy anywhere (laptop + phone)
1. Create a free Vercel account, install CLI: `npm i -g vercel`
2. In this folder run `vercel`, then `vercel env add GEMINI_API_KEY` (paste your key), then `vercel --prod`
3. Open the https URL on any device.
   - Android/Chrome: menu → Install app. iPhone/Safari: Share → Add to Home Screen. Laptop Chrome/Edge: install icon in address bar.
Optional env var MODEL to change the model. Without a key, Demo Mode still works.
Native store apps: wrap this site with Capacitor (`npx cap init`, point to the URL).
