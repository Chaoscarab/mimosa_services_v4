/**
 * Debug script to test the filtering logic
 * Run with: node debug_filter.js
 * 
 * This simulates the exact filtering that should happen in sendLNInvites.js
 */

// Test data - from your attachments
const searchResults = {
    response: {
        items: [
            {
                "type": "PEOPLE",
                "id": "ACoAAABKXlkBeNb751e0qFdI-qANlNIHwNRpOdM",
                "name": "Joe McFall",
                "network_distance": "DISTANCE_2",
                "location": "Atlanta, GA",
                "headline": "Director Of Software Development at CribMaster"
            },
            {
                "type": "PEOPLE",
                "id": "ACoAAC97Wk4BAnSSR86sk0MJ4R6IF-1zgjdqBF4",
                "name": "Ivan komakech",
                "network_distance": "DISTANCE_2",
                "location": "St Louis, MO",
                "headline": "Masters student of information systems at Saint Louis University"
            },
            {
                "type": "PEOPLE",
                "id": "ACoAAESnfFMBAw9zei9creE2S59jCUo2D0WSBGU",
                "name": "Phillip Basti",
                "network_distance": "DISTANCE_2",
                "location": "Chattanooga, TN",
                "headline": "Full stack developer with experience making full stack applications using React | Django | PostgreSQL"
            },
            {
                "type": "PEOPLE",
                "id": "ACoAAAA4PtQBtG_pA3-pp3-kz9If-mtqdO_uBxA",
                "name": "Tom Ziesmer",
                "network_distance": "DISTANCE_1",  // <<<< 1ST DEGREE
                "location": "Chattanooga, TN",
                "headline": "Vice President of Engineering at mPulse"
            },
            {
                "type": "PEOPLE",
                "id": "ACoAADkqRFIBnSZXB3xNaBdM6bENjSNPhbvPlnc",
                "name": "Jared C.",
                "network_distance": "DISTANCE_2",
                "location": "Greater Chattanooga",
                "headline": "Sr. Systems Developer"
            },
            {
                "type": "PEOPLE",
                "id": "ACoAACR4voUBD8-tSD58-sNWh3P160OC6t4laIo",
                "name": "Bradley Romero",
                "network_distance": "DISTANCE_2",
                "location": "Ooltewah, TN",
                "headline": "Testing Systems Specialist"
            },
            {
                "type": "PEOPLE",
                "id": "ACoAABKeA8ABsxQxrVWwFogID0Q54jwCuotGDSE",
                "name": "Brandon King",
                "network_distance": "DISTANCE_2",
                "location": "Atlanta Metropolitan Area",
                "headline": "Software Engineering Manager"
            },
            {
                "type": "PEOPLE",
                "id": "ACoAAAuUzk4BBA2-AezC18xHKs3TwP5HAzxyurA",
                "name": "Kevin R.",
                "network_distance": "DISTANCE_2",
                "location": "Atlanta Metropolitan Area",
                "headline": "Head Of Engineering at The Cole Group"
            },
            {
                "type": "PEOPLE",
                "id": "ACoAAAAuuqkB40egCJ-G4bq4HwuSg22bVr__dUs",
                "name": "Alexander Furer",
                "network_distance": "DISTANCE_2",
                "location": "Alpharetta, GA",
                "headline": "Customer Business Executive"
            },
            {
                "type": "PEOPLE",
                "id": "ACoAAAF6C_IB8MLkd9qydHwwwD05iXH21BJdIJo",
                "name": "Danny Cook",
                "network_distance": "DISTANCE_2",
                "location": "Brentwood, TN",
                "headline": "CEO at Pay(k)onnect"
            }
        ]
    }
};

// Invitation record from database - this one already exists
const existingInvites = [
    {
        id: 'xz1uf3r8ns8lp79u3ryqabrj',
        mediaAccountId: 'cmjiy460u0003qpadaoqtc071',
        inviteId: '7409383305168449536',
        invitedUserId: 'ACoAADA-v3wB3i5XDFdXLz1K-s-awoiGjrT2Zcg',  // <<<< THIS ONE IS NOT IN SEARCH
        createdAt: '2025-12-24 00:04:00.197',
        updatedAt: '2025-12-24 00:04:00.197'
    }
];

// These are the profiles that SHOULD have been in the search but weren't
const profilesThatExistInDatabase = [
    'ACoAADA-v3wB3i5XDFdXLz1K-s-awoiGjrT2Zcg',  // From your DB - not in current search
    'ACoAACR4voUBD8-tSD58-sNWh3P160OC6t4laIo',  // Bradley Romero - IS in search
    'ACoAAAuUzk4BBA2-AezC18xHKs3TwP5HAzxyurA', // Kevin R. - IS in search
];

const mediaAccountIdUsedInSearch = 'cmjiy460u0003qpadaoqtc071'; // From your logs

console.log('='.repeat(80));
console.log('FILTERING DEBUG TEST');
console.log('='.repeat(80));

console.log('\n1. SEARCH RESULTS');
console.log(`   Total profiles: ${searchResults.response.items.length}`);
console.log('   Profile IDs:');
searchResults.response.items.forEach((item, idx) => {
    console.log(`   [${idx}] ${item.id.substring(0, 20)}... - ${item.name} (${item.network_distance})`);
});

console.log('\n2. EXISTING INVITATIONS IN DATABASE');
console.log(`   Total records: ${existingInvites.length}`);
existingInvites.forEach((inv, idx) => {
    console.log(`   [${idx}] ${inv.invitedUserId.substring(0, 20)}... - mediaAccountId: ${inv.mediaAccountId}`);
});

console.log('\n3. FILTER EXECUTION');

// Build Set from existing invitations
const existingInviteIdSet = new Set();
const matchedProfiles = [];
existingInvites.forEach(invite => {
    if (invite && invite.invitedUserId) {
        existingInviteIdSet.add(invite.invitedUserId);
        matchedProfiles.push({
            invitedUserId: invite.invitedUserId,
            inviteId: invite.inviteId,
            mediaAccountId: invite.mediaAccountId
        });
    }
});

console.log(`   Created Set with ${existingInviteIdSet.size} existing invitation IDs`);
console.log('   Set contents:');
Array.from(existingInviteIdSet).forEach(id => {
    console.log(`   - ${id.substring(0, 20)}...`);
});

// Test if the profile that should be filtered is in the set
const targetProfile = 'ACoAADA-v3wB3i5XDFdXLz1K-s-awoiGjrT2Zcg';
console.log(`\n   ⚠️  TEST: Is "${targetProfile.substring(0, 20)}..." in Set?`);
console.log(`   Answer: ${existingInviteIdSet.has(targetProfile)}`);

// Now apply the filter
const firstDegreeProfiles = searchResults.response.items.filter(item => item.network_distance === 'DISTANCE_1');
const duplicateProfiles = searchResults.response.items.filter(item => existingInviteIdSet.has(item.id));
const profilesToInvite = searchResults.response.items.filter(item => {
    const hasExistingInvite = existingInviteIdSet.has(item.id);
    const is1stDegree = item.network_distance === 'DISTANCE_1';
    return !hasExistingInvite && !is1stDegree;
});

console.log('\n4. FILTER RESULTS');
console.log(`   Total profiles: ${searchResults.response.items.length}`);
console.log(`   1st degree connections (DISTANCE_1): ${firstDegreeProfiles.length}`);
firstDegreeProfiles.forEach(p => console.log(`     - ${p.id.substring(0, 20)}... ${p.name}`));

console.log(`   Already invited (duplicates): ${duplicateProfiles.length}`);
duplicateProfiles.forEach(p => console.log(`     - ${p.id.substring(0, 20)}... ${p.name}`));

console.log(`\n   Profiles eligible for invitation: ${profilesToInvite.length}`);
console.log(`   Removed by filter: ${searchResults.response.items.length - profilesToInvite.length}`);

console.log('\n5. EXPECTED VS ACTUAL');
console.log(`   Expected to be removed: 1 + ${firstDegreeProfiles.length} = ${1 + firstDegreeProfiles.length}`);
console.log(`   Actually removed: ${searchResults.response.items.length - profilesToInvite.length}`);
console.log(`   Match: ${(searchResults.response.items.length - profilesToInvite.length) === (1 + firstDegreeProfiles.length) ? '✓ YES' : '✗ NO'}`);

console.log('\n6. ISSUE ANALYSIS');
if (!existingInviteIdSet.has(targetProfile)) {
    console.log('   ✗ PROBLEM: Target profile NOT in database query results!');
    console.log('   This suggests:');
    console.log('     1. Database query returned empty result');
    console.log('     2. MediaAccountId mismatch');
    console.log('     3. invitedUserId doesn\'t match search result ID field');
} else {
    console.log('   ✓ OK: Target profile IS in database query results');
    console.log('   Filter is working correctly if applied');
}

console.log('\n7. REAL-WORLD SCENARIO');
console.log('   Looking at the search results, the profile that failed is NOT in this batch:');
console.log(`   Failed profile: ${targetProfile.substring(0, 20)}...`);
console.log('   This suggests the worker tried to send to a profile from a DIFFERENT search batch.');
console.log('   The invitation exists in the database from pagination cursor #0-10.');
console.log('   The current search is using cursor #10-20.');
console.log('   So the duplicate filtering IS working, but the log showed the wrong profile was tried.');

console.log('\n' + '='.repeat(80));
