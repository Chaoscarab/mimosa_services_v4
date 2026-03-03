/**
 * CLI Script for Seeding Test Data
 * Usage: node scripts/seed-test-data.js [command] [options]
 */

require('module-alias/register');
const {
    createTestMediaAccount,
    seedScheduledPosts,
    seedInviteSequence,
    seedFullTestData
} = require('../routes/globalTestUtilities/seedUtilities/seedDb');

const command = process.argv[2];
const options = {};

// Parse command line arguments
for (let i = 3; i < process.argv.length; i++) {
    const arg = process.argv[i];
    if (arg.startsWith('--')) {
        const [key, value] = arg.substring(2).split('=');
        options[key] = value;
    }
}

async function main() {
    try {
        console.log('🌱 Test Data Seeding Tool\n');

        switch (command) {
            case 'media-account': {
                console.log('Creating test MediaAccount...\n');
                const accountResult = await createTestMediaAccount();
                console.log('\n✅ MediaAccount created successfully!');
                console.log(`   User ID: ${accountResult.user.id}`);
                console.log(`   Workspace ID: ${accountResult.workspace.id}`);
                console.log(`   MediaAccount ID: ${accountResult.mediaAccount.id}`);
                console.log(`   Provider ID: ${accountResult.mediaAccount.providerId}`);
                break;
            }

            case 'posts': {
                if (!options.mediaAccountId || !options.workspaceId) {
                    console.error('❌ Error: --mediaAccountId and --workspaceId are required');
                    console.log('\nUsage: node scripts/seed-test-data.js posts --mediaAccountId=xxx --workspaceId=yyy');
                    process.exit(1);
                }
                console.log('Creating scheduled posts...\n');
                const posts = await seedScheduledPosts(options.mediaAccountId, options.workspaceId);
                console.log(`\n✅ Created ${posts.length} scheduled posts!`);
                break;
            }

            case 'invites': {
                if (!options.targetMediaAccountId || !options.sourceId) {
                    console.error('❌ Error: --targetMediaAccountId and --sourceId are required');
                    console.log('\nUsage: node scripts/seed-test-data.js invites --targetMediaAccountId=xxx --sourceId=yyy');
                    process.exit(1);
                }
                console.log('Creating invite sequences...\n');
                const inviteResult = await seedInviteSequence(
                    options.targetMediaAccountId,
                    options.sourceId
                );
                console.log('\n✅ Invite sequence created successfully!');
                console.log(`   People Search ID: ${inviteResult.peopleSearch.id}`);
                console.log(`   Connection Message ID: ${inviteResult.connectionMessage.id}`);
                console.log(`   Join Record ID: ${inviteResult.joinRecord.id}`);
                console.log(`   Note: Sequence will run continuously until completed`);
                break;
            }

            case 'full': {
                console.log('Creating full test environment...\n');
                const fullResult = await seedFullTestData(options.sourceId || null);
                console.log('\n✅ Full test environment created successfully!');
                console.log('\n📊 Summary:');
                console.log(`   User: ${fullResult.user.email}`);
                console.log(`   Workspace: ${fullResult.workspace.name}`);
                console.log(`   MediaAccount: ${fullResult.mediaAccount.name}`);
                console.log(`   Provider ID: ${fullResult.mediaAccount.providerId}`);
                console.log(`   Scheduled Posts: ${fullResult.posts.length}`);
                if (fullResult.inviteData) {
                    console.log(`   Invite Sequence: Active (will run until completed)`);
                } else {
                    console.log(`   Invite Sequence: Skipped (no source provided)`);
                }
                console.log('\n💡 To include invites, use: --sourceId=<CPeopleSearchConnectionMessage ID>');
                break;            }
            case 'help':
            default:
                console.log('Available Commands:\n');
                console.log('  media-account               Create test MediaAccount with dependencies');
                console.log('  posts                       Seed scheduled posts');
                console.log('    --mediaAccountId=xxx      Target MediaAccount ID (required)');
                console.log('    --workspaceId=yyy         Target Workspace ID (required)');
                console.log('  invites                     Seed invite sequences');
                console.log('    --targetMediaAccountId=xxx  Target MediaAccount ID (required)');
                console.log('    --sourceId=yyy            Source CPeopleSearchConnectionMessage ID (required)');
                console.log('  full                        Create complete test environment');
                console.log('    --sourceId=xxx            Source CPeopleSearchConnectionMessage ID (optional)');
                console.log('  help                        Show this help message\n');
                console.log('Examples:');
                console.log('  node scripts/seed-test-data.js full');
                console.log('  node scripts/seed-test-data.js full --sourceId=clxy123abc');
                console.log('  node scripts/seed-test-data.js posts --mediaAccountId=clxy456 --workspaceId=clxy789\n');
                break;
        }

        process.exit(0);
    } catch (error) {
        console.error('\n❌ Error:', error.message);
        console.error(error);
        process.exit(1);
    }
}

main();
