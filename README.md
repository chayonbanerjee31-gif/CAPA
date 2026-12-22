# Sparrow Production

Season-wise garment production app: daily cutting / sewing / washing / finishing / packing entry, a live dashboard, and update from the production Excel file.

## ব্যবহার
1. Zip-টি একটি folder-এ extract করে `SparrowProduction.exe` চালু করুন। Browser-এ app খুলবে। কালো window-টি খোলা রাখুন।
2. একই network-এর অন্য PC বা phone থেকে কালো window-তে দেখানো `http://…:8787` ঠিকানায় যান। Windows Firewall জিজ্ঞেস করলে **Private networks → Allow** দিন।
3. সব অংশে password লাগে। **Daily Entry**-তে login করলে শুধু entry করা যায়; **Dashboard, Season Data, Excel Update, Settings** খুলতে Manager password লাগে। **Settings → Password** থেকে দুটি আলাদা করা যায়।
4. সব data `.exe`-র পাশের `SparrowData` folder-এ থাকে। App update করতে শুধু `.exe` বদলান, folder-টি রাখুন।

Manager password ভুলে গেলে, main PC-তে: `SparrowProduction.exe -set-password NEWPASSWORD`

## Build
Needs Go and Node, no packages to install.

    INITIAL_PASSWORD=... node build.js      # dist/SparrowProduction.exe, dist/Sparrow-Offline.html
    node test/roundtrip.js                  # tests with made-up data

`web/engine.js` calculates the dashboard, `web/xlsx.js` reads and writes the workbook, `web/app.js` has the screens, `web/api.js` the storage, and `main.go` the server. `tools/excel_oracle.py` evaluates a workbook's own Dashboard formulas, for comparing with the engine.

Never commit production data, workbooks or passwords. `dist/`, `SparrowData/` and `*.xlsx` are ignored.
