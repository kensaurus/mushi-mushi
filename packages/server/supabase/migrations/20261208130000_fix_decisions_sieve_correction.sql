-- =============================================================================
-- Migration: 20261208130000_fix_decisions_sieve_correction
-- Purpose:   Correct the 104 fix_decisions rows written on 2026-12-06 by the
--            first sieve of open AI fix PRs (ADR 0124). Data only, no schema.
--
-- What went wrong (both writer faults, not real data):
--   1. The sieve ran through the console in an agent-driven browser launched
--      with --disable-blink-features=AutomationControlled, so
--      navigator.webdriver read false and 86 closes were recorded as a
--      person's (console_session). They were agent decisions under the lead's
--      ruling: deciderFromConsole(…, automated = true) writes
--      external / console_automation.
--   2. Close PR never asked whether a PR was folded into another, so members
--      carried into a fold PR were recorded as rejected (fixed separately:
--      "a PR closed as folded into another is recorded as folded").
--   18 more rows were GitHub closes by an agent using the owner's login
--   (github_login): kept as github_login evidence, decided_by_kind external.
--
-- Classification (every row; source of truth = the fold PRs' "Mushi report"
-- lines and the sieve's close record):
--   folded                 20  -> folded / fold_agent / fold_listing
--   rejected, console      59  -> rejected / external / console_automation
--   fold not yet opened     6  -> rejected / external / console_automation
--                               (its batch PR has no PR yet; the release scan
--                               upgrades a listed member to folded when it ships)
--   superseded              1  -> superseded / external / console_automation
--   rejected, GitHub agent 18  -> rejected / external / github_login
-- Counts before: 104 rejected, 104 decided_by_kind person.
-- Counts after:  83 rejected, 20 folded, 1 superseded; 0 person.
--
-- Every update matches the attempt ids below AND the row's state as written
-- by the sieve, so it is idempotent, never touches a row a later path already
-- changed (a fold that shipped), and matches nothing on any other database.
--
-- Rollback (restores only rows still in the corrected state):
--   update public.fix_decisions set decision = 'rejected', decided_by_kind = 'person', actor_evidence = 'console_session', updated_at = now()
--    where actor_evidence in ('console_automation', 'fold_listing') and fix_attempt_id = any(<the ids of classes folded, console, pending, superseded>)
--      and ((decision = 'folded' and decided_by_kind = 'fold_agent') or (decision in ('rejected', 'superseded') and decided_by_kind = 'external'));
--   update public.fix_decisions set decided_by_kind = 'person', updated_at = now()
--    where actor_evidence = 'github_login' and decided_by_kind = 'external' and decision = 'rejected' and fix_attempt_id = any(<the GitHub agent ids>);
-- =============================================================================

do $$
declare
  v_folded uuid[] := array[
    '1c4fdab5-f3d2-4f2e-b7fc-7b7bc747703b', '2087f435-18ac-4536-87e7-7731a6befc22', '34192dc6-efbe-4764-af63-e195b2d374da',
    '4425f498-7825-4710-b70d-1fc23db37eca', '44d68c8b-af04-4be7-82f3-8a049377d4ac', '571cecc0-aa68-418a-86a4-9af624229048',
    '607bab74-7f94-4e7e-b2c9-d04dc5242286', '82992db3-9980-47b2-abfe-4deaae608728', 'a1568333-21ba-4229-92ae-cc3417163129',
    'a9929825-758c-4357-9384-36dafec9a1a4', 'b69203b2-52d6-489c-ba09-148062e82961', 'b8729d8e-4117-40a0-9318-17bfe9ca4b0c',
    'c416d139-3d8c-47ee-9564-cacb80fc7805', 'ca78e3f5-ed58-415c-9474-369c05257f51', 'ceab9179-5870-452a-9169-79f80ffca7e1',
    'def9d2b3-dbd8-4030-bca9-5a64c4fdec77', 'ed9db272-07a0-411a-b22c-e4e082049295', 'f63898a5-7a84-4c3c-b9b0-944bebc9acd0',
    'fb840691-cd34-4bf2-a1c3-2eecf3275672', 'ff02428c-2196-4b4c-a10d-65466bb6b4b0'
  ]::uuid[];
  v_console_rejected uuid[] := array[
    '0387ceb8-e2d8-4747-86ba-f45b46c65c42', '0a2f7114-1f2d-499a-af20-7176c269c241', '0af38517-9742-4058-8469-27335ff79a49',
    '0b6f0e0a-3d9f-48fa-89b2-cd2e5ae19be6', '0db7de9e-29e2-4f50-b554-1af0d172255c', '1184d443-21cc-4d32-b7d3-903c6db6d839',
    '1314b1ed-2d49-4d17-8689-2e4b88d27a20', '138fcc40-5532-46c0-8281-f95d0a2701da', '19dec8ac-7465-4e5c-870f-04adec3bd236',
    '1b8b4cf9-b51e-4527-91e6-5f590476d457', '1c0260a9-08ca-46d6-b9fb-05e583fb6f80', '1dff8610-9dc4-4e00-9c24-10dc5e19c37b',
    '1ff7899d-4423-4939-b614-c5c5fff6d556', '276bf8bc-d9f1-4cfa-bb25-7b499e6b6f19', '27a1be98-1538-495f-9f41-c9ad08820b20',
    '293bcc5b-250d-473e-a462-cda4908acd29', '2de6da2f-ca68-4ef1-8f07-725cd2e653fd', '2f855714-0016-4c41-be11-1d4ff663cadc',
    '321a270a-5144-45c5-9622-e7a5c051711a', '3278a296-548a-4f72-a861-742b05cf4b82', '3887fc97-3ff8-4fde-b7c3-434657fec2b2',
    '398ab098-1e72-4367-b32b-990d8b4010ca', '3d34e116-7e4b-408e-a74a-5169af3903cc', '3eb14300-975f-467a-ad0c-c2080ec2f016',
    '413c45c3-b278-476d-8269-75d519afb3ce', '46439540-f528-4510-87db-834327fc997d', '55fbe566-fdb8-4522-bea2-ba93143adfc3',
    '5cba124e-fd02-41e9-8ffe-f5fc149c457d', '5f067452-5eae-482b-b3b9-2d1c50a76f14', '61619589-62ef-4555-b62a-c3267a957d5a',
    '6419af63-c5e8-47ed-9602-3620b807718a', '6f902201-ad38-4829-9e8e-036b87a7020f', '71f4c10a-8f0e-4bcf-81ce-86613e0d35a3',
    '81f3b66c-c7cc-4b0c-80da-4ed79054a4f0', '8286f76c-9829-42ec-a6fe-9a1c721d0383', '83f0d6e0-f641-46b7-ac96-a2e33120da63',
    '84ee6b92-77bf-4eba-9c65-7ee96792c604', '85a8e68e-1069-466b-99a6-9b0570b8796e', '89160a04-3c5d-4c9e-adb6-b7a5dc50ad72',
    '89348aa6-4cee-47d5-8a6d-178e78f1c9cf', '9831245b-d560-4429-9ce2-656b86155a56', 'a377745f-d169-4160-9d9d-063f82929b46',
    'a5a21838-12e3-422f-b0fd-a601b4b7b044', 'a5ce0262-5c1c-4c87-95a2-a0e761390639', 'a8d61f50-e6a8-4907-b82b-9a09ffededca',
    'aa51606c-48bd-4719-81f3-d1bc668e5b92', 'ae6982e5-1a8d-44fa-ad4f-6d48d80c5ca5', 'ae91ee48-6b46-497f-9e28-6054588201e2',
    'b99d2663-7938-4e74-a30c-94b97c693a7f', 'bd9393e0-9d11-42a0-8560-5fb95e341604', 'c30ea506-88bc-4939-bd46-17a3ac380702',
    'cf1e6f07-9aec-4f30-8ecb-ebe1bbd514bd', 'e30cd498-3dcd-4751-a10e-a16db7abeab1', 'e4a0c748-cdcb-4152-b0be-3ea0e4fecf66',
    'e61ea6d5-654f-40c8-884f-6e1229aa73ff', 'e869ee01-3485-4f44-a6f9-4fa39aec1489', 'ecb042ba-c008-4fa0-9bcb-839713960110',
    'eebc7491-63bf-44b1-9d6b-5c5f91d1cbeb', 'fd20b156-b4fc-40ca-af88-7f0e37dea7a8',
    -- the fold whose batch PR is not opened yet
    '44e94b83-fda7-4f30-a11d-4dc1758272f3', '6a197da0-2384-4831-af8a-9edc1a389622', '972bb517-602a-43f9-8ee4-0b971f937c18',
    '9b51bdc7-aa24-44ab-9239-8cdb6d382b1f', 'd2b2782d-ab05-47f9-83f4-021b7c4b31d4', 'f764533d-0a91-40af-9e7e-d4852e6c00c5'
  ]::uuid[];
  v_superseded uuid[] := array['6e7edcae-224d-4cc5-b8f9-cc22a11d4b35']::uuid[];
  v_github_agent uuid[] := array[
    '06aeb2c4-f05c-422f-b45a-21a5e329a2a8', '1c3b2c5c-81ae-46ac-989f-8153c48d01ac', '25f8c857-40ea-4f19-94df-4565a090d36f',
    '2fdd722e-b407-48ad-b46e-720fb177b6c1', '306a61ae-0aaf-403a-840c-c8cfd8bc923c', '3fc85783-f4dc-436e-b05d-4f01bbb440fe',
    '48453b96-f82c-41a5-9f63-3b4f49e1fd5c', '4afad4e9-051f-42f5-a440-f4699e21a0f2', '4d8c2c3a-1bbb-4e35-97e0-5c249891bf9c',
    '60493d7f-7b1d-4e2d-84b7-affd9b235c6b', '737da68f-0297-453b-bb5b-09fe5a521f4b', '7da04e74-a10e-409c-92ac-9ee1dea415e0',
    '85d89376-7d79-40d6-942e-0942a6a86543', '93cf59c9-7f30-4fc9-b9e5-07f9deff4276', '9c94cb4b-fbe2-4b1e-b83f-f3dbe3d6b8b7',
    'a70d9f4b-9317-419a-b561-1afbe13d5fba', 'a867f72d-0bef-4b14-92dd-e254ef89ed2b', 'ad6f3dbf-729e-4195-9a8a-533595e5fced'
  ]::uuid[];
begin
  if to_regclass('public.fix_decisions') is null then
    return;
  end if;

  update public.fix_decisions
     set decision = 'folded', decided_by_kind = 'fold_agent', actor_evidence = 'fold_listing', updated_at = now()
   where fix_attempt_id = any(v_folded)
     and decision = 'rejected' and decided_by_kind = 'person' and actor_evidence = 'console_session';

  update public.fix_decisions
     set decided_by_kind = 'external', actor_evidence = 'console_automation', updated_at = now()
   where fix_attempt_id = any(v_console_rejected)
     and decision = 'rejected' and decided_by_kind = 'person' and actor_evidence = 'console_session';

  update public.fix_decisions
     set decision = 'superseded', decided_by_kind = 'external', actor_evidence = 'console_automation', updated_at = now()
   where fix_attempt_id = any(v_superseded)
     and decision = 'rejected' and decided_by_kind = 'person' and actor_evidence = 'console_session';

  update public.fix_decisions
     set decided_by_kind = 'external', updated_at = now()
   where fix_attempt_id = any(v_github_agent)
     and decision = 'rejected' and decided_by_kind = 'person' and actor_evidence = 'github_login';
end $$;
