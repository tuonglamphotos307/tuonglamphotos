'use strict';

// Optional built-in Google OAuth client ("Desktop app" type), filled in once by whoever builds DriveDock.
//
// With these set, every user just clicks "Kết nối Google" and Google's consent page opens in their own
// browser (Chrome, Firefox, Edge...). Nobody has to create a Google Cloud project or paste keys.
//
// Create the client once at https://console.cloud.google.com/auth/clients (Create client -> Desktop app).
// A Desktop-app client secret is not confidential (Google's docs say so), so it is fine to ship it.
//
// Note: while the Google Auth Platform app is in "Testing", only the test users you list can sign in and
// tokens expire after 7 days. "In production" lifts both; Google shows an "unverified app" screen until
// the app passes verification (needed when many outside users will use it).
module.exports = {
  clientId: '',
  clientSecret: '',
};
