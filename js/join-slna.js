(function () {
    function initJoinForm() {
        var form = document.getElementById('join-form');
        var alertBox = document.getElementById('join-form-alert');

        if (!form || !alertBox) {
            return;
        }

        var receiptInput = document.getElementById('payment-receipt');
        var receiptName = document.getElementById('payment-receipt-name');

        var photoInput = document.getElementById('id-photo');
        var photoName = document.getElementById('id-photo-name');
        var photoPreview = document.getElementById('id-photo-preview-image');
        var photoPlaceholder = document.getElementById(
            'id-photo-preview-placeholder'
        );

        var submitButton = form.querySelector('button[type="submit"]');
        var maxFileSize = 5 * 1024 * 1024;

        // ---- SLNC registration toggle ----
        // SLNC registration is not mandatory yet. Ticking this hides and
        // un-requires the two SLNC fields instead of leaving them required
        // but impossible to satisfy; the backend stores null for both.
        function initSlncToggle() {
            var checkbox = document.getElementById('slnc-not-registered');
            var numberGroup = document.getElementById('slnc-registration-group');
            var dateGroup = document.getElementById('slnc-registration-date-group');
            var numberInput = document.getElementById('slnc-registration');
            var dateInput = document.getElementById('slnc-registration-date');

            if (!checkbox || !numberGroup || !dateGroup || !numberInput || !dateInput) {
                return;
            }

            function applySlncState() {
                var notRegistered = checkbox.checked;

                numberGroup.hidden = notRegistered;
                dateGroup.hidden = notRegistered;

                numberInput.required = !notRegistered;
                dateInput.required = !notRegistered;

                if (notRegistered) {
                    numberInput.value = '';
                    dateInput.value = '';
                    clearFieldError(numberInput);
                    clearFieldError(dateInput);
                }
            }

            checkbox.addEventListener('change', applySlncState);
            form.addEventListener('reset', applySlncState);

            applySlncState();

            return applySlncState;
        }

        // ---- Membership category (Lifetime / Ordinary / Associate) ----
        // Associate membership is for students: the job fields
        // (data-hide-for="associate") are hidden AND disabled, so they are
        // neither validated nor sent, and the study fields
        // (data-only-for="associate") appear instead. Labels with
        // data-text-<type> switch wording. ?category= preselects a type.
        var CATEGORY_LABELS = {
            lifetime: 'Lifetime Membership',
            ordinary: 'Ordinary Membership',
            associate: 'Associate Membership'
        };
        var categoryFees = {};

        function selectedCategory() {
            var checked = form.querySelector('input[name="membershipType"]:checked');
            return checked ? checked.value : 'lifetime';
        }

        function setGroupVisible(group, visible) {
            group.hidden = !visible;
            group.querySelectorAll('input, select, textarea').forEach(function (input) {
                input.disabled = !visible;
                if (!visible) {
                    clearFieldError(input);
                }
            });
        }

        function formatFee(amount) {
            return amount === null || amount === undefined
                ? 'To be announced'
                : 'Rs. ' + Number(amount).toLocaleString('en-LK');
        }

        function applyCategory(applySlncState) {
            var type = selectedCategory();

            form.querySelectorAll('[data-hide-for]').forEach(function (group) {
                setGroupVisible(group, group.getAttribute('data-hide-for').split(' ').indexOf(type) === -1);
            });

            form.querySelectorAll('[data-only-for]').forEach(function (group) {
                setGroupVisible(group, group.getAttribute('data-only-for').split(' ').indexOf(type) !== -1);
            });

            // The SLNC checkbox decides whether its two fields show (for
            // nurses); re-apply it after the category toggle.
            if (type !== 'associate' && applySlncState) {
                applySlncState();
            }

            form.querySelectorAll('[data-text-default]').forEach(function (el) {
                el.textContent = el.getAttribute('data-text-' + type) || el.getAttribute('data-text-default');
            });

            var feeLabel = document.getElementById('selected-fee-label');
            var feeAmount = document.getElementById('selected-fee-amount');
            var feePeriod = document.getElementById('selected-fee-period');

            if (feeLabel) feeLabel.textContent = CATEGORY_LABELS[type];
            if (feeAmount && categoryFees[type] !== undefined) feeAmount.textContent = formatFee(categoryFees[type]);
            if (feePeriod) feePeriod.textContent = type === 'lifetime' ? 'one-time' : 'per year (12 months from approval)';
        }

        function initMembershipCategory(applySlncState) {
            var radios = form.querySelectorAll('input[name="membershipType"]');

            if (!radios.length) {
                return;
            }

            var wanted = (new URLSearchParams(window.location.search).get('category') || '').toLowerCase();
            var aliases = { lt: 'lifetime', om: 'ordinary', am: 'associate' };
            wanted = aliases[wanted] || wanted;

            radios.forEach(function (radio) {
                if (radio.value === wanted) {
                    radio.checked = true;
                }
                radio.addEventListener('change', function () {
                    applyCategory(applySlncState);
                });
            });

            // form.reset() puts the radios back to Lifetime: follow it.
            form.addEventListener('reset', function () {
                window.setTimeout(function () {
                    applyCategory(applySlncState);
                }, 0);
            });

            applyCategory(applySlncState);

            fetch(SLNA_CONFIG.API_BASE_URL + '/membership-fees')
                .then(function (response) { return response.ok ? response.json() : []; })
                .then(function (fees) {
                    (Array.isArray(fees) ? fees : []).forEach(function (fee) {
                        if (CATEGORY_LABELS[fee.key]) {
                            categoryFees[fee.key] = fee.is_tba ? null : fee.amount;
                        }
                    });
                    applyCategory(applySlncState);
                })
                .catch(function () {});
        }

        // ---- Reusable inline field-error display ----
        // Radio/checkbox fields show their error and highlight against the
        // group wrapper (the row of options, or the checkbox's own label)
        // rather than the individual input, since bordering a single radio
        // button isn't a meaningful error indicator.
        function errorAnchor(input) {
            if (input.type === 'radio' || input.type === 'checkbox') {
                return input.closest('.radio-options') ||
                    input.closest('.checkbox-label') ||
                    input.closest('fieldset') ||
                    input;
            }

            return input;
        }

        function errorHighlightTarget(input) {
            if (input.type === 'radio' || input.type === 'checkbox') {
                return input.closest('.radio-options') ||
                    input.closest('.checkbox-label') ||
                    input;
            }

            return input;
        }

        // All radios sharing a name are one logical field: per the HTML spec,
        // every radio in a required group reports valueMissing (not just the
        // one carrying the `required` attribute), so each fires its own
        // "invalid" event. Route them to a single shared error id/element
        // and keep validity in sync across the whole group, not just the
        // one radio that happened to trigger the check.
        function errorId(input) {
            if (input.type === 'radio' && input.name) {
                return input.name + '-error';
            }

            return input.id + '-error';
        }

        function groupMembers(input) {
            if (input.type === 'radio' && input.name) {
                return Array.prototype.slice.call(
                    form.querySelectorAll('input[type="radio"][name="' + input.name + '"]')
                );
            }

            return [input];
        }

        function getOrCreateErrorElement(input) {
            var id = errorId(input);
            var existing = document.getElementById(id);

            if (existing) {
                return existing;
            }

            var errorEl = document.createElement('p');
            errorEl.id = id;
            errorEl.className = 'field-error-message';
            errorEl.setAttribute('role', 'alert');

            errorAnchor(input).insertAdjacentElement('afterend', errorEl);

            return errorEl;
        }

        function showFieldError(input, message) {
            var errorEl = getOrCreateErrorElement(input);

            errorEl.textContent = message;
            errorEl.hidden = false;

            errorHighlightTarget(input).classList.add('input-error');

            groupMembers(input).forEach(function (member) {
                member.setAttribute('aria-invalid', 'true');
                member.setAttribute('aria-describedby', errorEl.id);

                // Keep the native validity in sync so form.checkValidity() still blocks submit.
                member.setCustomValidity(message);
            });
        }

        function clearFieldError(input) {
            var errorEl = document.getElementById(errorId(input));

            if (errorEl) {
                errorEl.hidden = true;
                errorEl.textContent = '';
            }

            errorHighlightTarget(input).classList.remove('input-error');

            groupMembers(input).forEach(function (member) {
                member.removeAttribute('aria-invalid');
                member.setCustomValidity('');
            });
        }

        // ---- Sri Lankan phone number handling ----
        var phoneFieldIds = [
            'mobile-number',
            'whatsapp-number',
            'residential-number',
            'office-number'
        ];

        function stripPhoneSeparators(input) {
            input.addEventListener('input', function () {
                var cursorPos = input.selectionStart;
                var cleaned = input.value.replace(/[\s-]/g, '');

                if (cleaned !== input.value) {
                    input.value = cleaned;
                    if (cursorPos !== null) {
                        input.setSelectionRange(cursorPos - 1, cursorPos - 1);
                    }
                }
            });
        }

        phoneFieldIds.forEach(function (id) {
            var input = document.getElementById(id);
            if (input) {
                stripPhoneSeparators(input);
            }
        });

        // ---- Sri Lankan NIC formatting ----
        var nicInput = document.getElementById('nic-number');

        if (nicInput) {
            nicInput.addEventListener('input', function () {
                var cursorPos = nicInput.selectionStart;
                var cleaned = nicInput.value
                    .replace(/\s/g, '')
                    .toUpperCase();

                if (cleaned !== nicInput.value) {
                    nicInput.value = cleaned;
                    if (cursorPos !== null) {
                        nicInput.setSelectionRange(cursorPos, cursorPos);
                    }
                }
            });
        }

        // // ---- Sri Lankan NIC formatting + structural validation ----
        // var nicInput = document.getElementById('nic-number');
        //
        // function isValidSriLankanNic(value) {
        //     var v = String(value || '').trim().toUpperCase();
        //     var currentYear = new Date().getFullYear();
        //
        //     var oldMatch = /^([0-9]{2})([0-9]{3})([0-9]{4})[VX]$/.exec(v);
        //     var newMatch = /^(19|20)([0-9]{2})([0-9]{3})([0-9]{4})$/.exec(v);
        //
        //     function isValidDayField(dayField) {
        //         var day = parseInt(dayField, 10);
        //         var isFemale = day > 500;
        //         var normalizedDay = isFemale ? day - 500 : day;
        //         return normalizedDay >= 1 && normalizedDay <= 366;
        //     }
        //
        //     if (oldMatch) {
        //         // Old NIC only covers 1900s births (issued before year 2000 rollout).
        //         return isValidDayField(oldMatch[2]);
        //     }
        //
        //     if (newMatch) {
        //         var century = newMatch[1]; // "19" or "20"
        //         var yearSuffix = newMatch[2]; // last two digits
        //         var fullYear = parseInt(century + yearSuffix, 10);
        //         var dayField = newMatch[3];
        //
        //         if (fullYear < 1900 || fullYear > currentYear) {
        //             return false;
        //         }
        //
        //         return isValidDayField(dayField);
        //     }
        //
        //     return false;
        // }
        //
        // if (nicInput) {
        //     nicInput.addEventListener('input', function () {
        //         var cursorPos = nicInput.selectionStart;
        //         var cleaned = nicInput.value
        //             .replace(/\s/g, '')
        //             .toUpperCase();
        //
        //         if (cleaned !== nicInput.value) {
        //             nicInput.value = cleaned;
        //             if (cursorPos !== null) {
        //                 nicInput.setSelectionRange(cursorPos, cursorPos);
        //             }
        //         }
        //
        //         // Clear any previous structural-validity error while the user is typing.
        //         nicInput.setCustomValidity('');
        //     });
        //
        //     nicInput.addEventListener('blur', function () {
        //         var value = nicInput.value.trim();
        //
        //         if (!value) {
        //             return;
        //         }
        //
        //         if (!isValidSriLankanNic(value)) {
        //             nicInput.setCustomValidity(
        //                 'Enter a valid Sri Lankan NIC number.'
        //             );
        //         } else {
        //             nicInput.setCustomValidity('');
        //         }
        //     });
        // }

        function showMessage(type, message, allowHtml) {
            alertBox.className = 'alert alert-' + type;

            if (allowHtml) {
                alertBox.innerHTML = message;
            } else {
                alertBox.textContent = message;
            }

            alertBox.scrollIntoView({
                behavior: 'smooth',
                block: 'center'
            });
        }

        function clearJoinFormMessage() {
            alertBox.className = '';
            alertBox.textContent = '';
        }

        function showSelectedFile(input, output) {
            if (!input || !output) {
                return;
            }

            var file = input.files[0];

            output.textContent = file
                ? 'Selected file: ' + file.name
                : '';
        }

        function isAllowedReceipt(file) {
            return [
                'application/pdf',
                'image/jpeg',
                'image/png'
            ].indexOf(file.type) !== -1;
        }

        function isAllowedImage(file) {
            return [
                'image/jpeg',
                'image/png'
            ].indexOf(file.type) !== -1;
        }

        function escapeHtml(value) {
            return String(value || '')
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;')
                .replace(/'/g, '&#039;');
        }

        // ---- File field validation (shared by the change listeners below and by submit) ----
        function receiptFieldError(file) {
            if (!file) {
                return 'Please upload your bank receipt.';
            }
            if (file.size > maxFileSize) {
                return 'This file must be 5 MB or smaller.';
            }
            if (!isAllowedReceipt(file)) {
                return 'Upload a PDF, JPG, JPEG, or PNG file.';
            }
            return null;
        }

        function photoFieldError(file) {
            if (!file) {
                return 'Please upload your passport-size photograph.';
            }
            if (file.size > maxFileSize) {
                return 'This file must be 5 MB or smaller.';
            }
            if (!isAllowedImage(file)) {
                return 'Upload a JPG, JPEG, or PNG image.';
            }
            return null;
        }

        if (receiptInput) {
            receiptInput.addEventListener('change', function () {
                showSelectedFile(receiptInput, receiptName);

                var error = receiptFieldError(receiptInput.files[0]);

                if (error) {
                    showFieldError(receiptInput, error);
                } else {
                    clearFieldError(receiptInput);
                }
            });

            // Native "required" fires this on submit before our own file
            // checks below ever run -- show the same friendly message.
            receiptInput.addEventListener('invalid', function (event) {
                event.preventDefault(); // suppress the native bubble -- we render our own message below
                showFieldError(receiptInput, receiptFieldError(receiptInput.files[0]) || receiptInput.validationMessage);
            });
        }

        if (photoInput) {
            photoInput.addEventListener('change', function () {
                var file = photoInput.files[0];

                showSelectedFile(photoInput, photoName);

                var error = photoFieldError(file);

                if (error) {
                    showFieldError(photoInput, error);
                } else {
                    clearFieldError(photoInput);
                }

                if (!file || !isAllowedImage(file)) {
                    photoPreview.removeAttribute('src');
                    photoPreview.style.display = 'none';
                    photoPlaceholder.style.display = 'inline';
                    return;
                }

                var reader = new FileReader();

                reader.onload = function (event) {
                    photoPreview.src = event.target.result;
                    photoPreview.style.display = 'block';
                    photoPlaceholder.style.display = 'none';
                };

                reader.readAsDataURL(file);
            });

            // Native "required" fires this on submit before our own file
            // checks below ever run -- show the same friendly message.
            photoInput.addEventListener('invalid', function (event) {
                event.preventDefault(); // suppress the native bubble -- we render our own message below
                showFieldError(photoInput, photoFieldError(photoInput.files[0]) || photoInput.validationMessage);
            });
        }

        function focusFirstInvalidField() {
            var invalidField = form.querySelector(':invalid');

            if (!invalidField) {
                return;
            }

            var container = invalidField.closest('.form-group, fieldset') || invalidField;

            container.scrollIntoView({
                behavior: 'smooth',
                block: 'center'
            });

            invalidField.focus({ preventScroll: true });
        }

        // ---- Inline validation as the user fills in the form ----
        // Browsers only show their built-in error bubble on submit, and it
        // looks/behaves differently per browser. Instead we suppress it and
        // render our own inline message + red outline next to each field:
        // on blur (so we don't flag a field mid-type), live-clearing as
        // soon as the value becomes valid again, and on every invalid
        // field when the form is submitted.
        // File inputs (receipt/photo) are validated separately above, since
        // they need the custom size/type checks rather than just native
        // constraints -- excluded here so this generic wiring doesn't clear
        // their error the moment *any* file is chosen.
        var liveValidatedFields = form.querySelectorAll('input:not([type="file"]), select, textarea');

        // Clears custom validity across the whole group (not just this one
        // field) before re-checking, so fixing a radio group via a *different*
        // member than the one that first showed the error still clears it.
        function revalidateField(field) {
            groupMembers(field).forEach(function (member) {
                member.setCustomValidity('');
            });

            if (field.validity.valid) {
                clearFieldError(field);
            } else {
                showFieldError(field, field.validationMessage);
            }
        }

        liveValidatedFields.forEach(function (field) {
            field.addEventListener('invalid', function (event) {
                event.preventDefault(); // suppress the native bubble -- we render our own message below
                showFieldError(field, field.validationMessage);
            });

            field.addEventListener('blur', function () {
                revalidateField(field);
            });

            function clearOnceFixed() {
                if (!errorHighlightTarget(field).classList.contains('input-error')) {
                    return;
                }

                revalidateField(field);
            }

            field.addEventListener('input', clearOnceFixed);
            field.addEventListener('change', clearOnceFixed);
        });

        // ---- Early duplicate check on the NIC ----
        // As soon as a well-formed NIC is entered, ask the backend whether it
        // already belongs to a member or to an application in progress. If so,
        // the reason shows under the NIC field and the form can't be submitted
        // (showFieldError sets custom validity). Registered after the generic
        // blur re-validation above, which clears custom errors, so the message
        // is put back while the NIC is unchanged. The backend repeats this
        // check on submit, so a failed lookup here just lets the form through.
        var nicCheck = { value: null, message: null, pending: null };

        function currentNic() {
            return nicInput ? nicInput.value.replace(/\s/g, '').toUpperCase() : '';
        }

        function applyNicBlock() {
            if (nicCheck.message && currentNic() === nicCheck.value) {
                showFieldError(nicInput, nicCheck.message);
            }
        }

        function checkNicAvailability() {
            var nic = currentNic();

            if (!/^([0-9]{9}[VX]|[0-9]{12})$/.test(nic)) {
                return Promise.resolve();
            }

            if (nicCheck.value === nic) {
                return nicCheck.pending || Promise.resolve(applyNicBlock());
            }

            nicCheck.value = nic;
            nicCheck.message = null;
            nicCheck.pending = fetch(SLNA_CONFIG.API_BASE_URL + '/membership/applications/check-nic', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ nicNumber: nic })
            })
                .then(function (response) { return response.json(); })
                .then(function (data) {
                    if (nicCheck.value === nic && data && data.available === false) {
                        nicCheck.message = data.message;
                    }
                })
                .catch(function () { /* offline or rate-limited: the submit check still applies */ })
                .then(function () {
                    if (nicCheck.value === nic) {
                        nicCheck.pending = null;
                        applyNicBlock();
                    }
                });

            return nicCheck.pending;
        }

        if (nicInput) {
            nicInput.addEventListener('blur', checkNicAvailability);
            nicInput.addEventListener('change', checkNicAvailability);
        }

        form.addEventListener('submit', async function (event) {
            event.preventDefault();

            alertBox.className = '';
            alertBox.textContent = '';

            // Wait for (or redo) the NIC check, so a quick click can't skip it.
            await checkNicAvailability();

            if (!form.checkValidity()) {
                focusFirstInvalidField();
                return;
            }

            var receipt = receiptInput ? receiptInput.files[0] : null;
            var photo = photoInput ? photoInput.files[0] : null;
            var fileFieldInvalid = false;

            var receiptError = receiptInput ? receiptFieldError(receipt) : null;
            if (receiptError) {
                showFieldError(receiptInput, receiptError);
                fileFieldInvalid = true;
            } else if (receiptInput) {
                clearFieldError(receiptInput);
            }

            var photoError = photoInput ? photoFieldError(photo) : null;
            if (photoError) {
                showFieldError(photoInput, photoError);
                fileFieldInvalid = true;
            } else if (photoInput) {
                clearFieldError(photoInput);
            }

            if (fileFieldInvalid) {
                focusFirstInvalidField();
                return;
            }

            var apiBase = SLNA_CONFIG.API_BASE_URL;
            var formData = new FormData(form);

            document.body.classList.add('is-busy');
            if (submitButton) {
                submitButton.disabled = true;
                submitButton.textContent = 'Submitting Application...';
            }

            try {
                var response = await fetch(
                    apiBase + '/membership/applications',
                    {
                        method: 'POST',
                        body: formData
                    }
                );

                var data = await response.json().catch(function () {
                    return {};
                });

                if (!response.ok) {
                    var details = Array.isArray(data.details)
                        ? ' ' + data.details.join(' ')
                        : '';

                    throw new Error(
                        (data.message ||
                            'Unable to submit your application. Please try again.') +
                        details
                    );
                }

                var referenceNumber = escapeHtml(data.referenceNumber);
                var appliedFor = CATEGORY_LABELS[selectedCategory()] || 'membership';

                form.reset();

                receiptName.textContent = '';
                photoName.textContent = '';

                photoPreview.removeAttribute('src');
                photoPreview.style.display = 'none';
                photoPlaceholder.style.display = 'inline';

                showMessage(
                    'success',
                    '<div class="application-success-message">' +
                    '<div class="application-success-title">' +
                    '✓ Application Received' +
                    '</div>' +
                    '<p>' +
                    'Your ' + escapeHtml(appliedFor) + ' application has been received ' +
                    'and is awaiting review by the SLNA Secretariat. ' +
                    'A confirmation has been emailed to you.' +
                    '</p>' +
                    '<div class="application-reference-box">' +
                    '<span class="application-reference-label">' +
                    'Your Application Reference Number' +
                    '</span>' +
                    '<strong class="application-reference-number">' +
                    referenceNumber +
                    '</strong>' +
                    '</div>' +
                    '<p class="application-reference-help">' +
                    'Please save this reference number. You will need it ' +
                    'to check the status of your application.' +
                    '</p>' +
                    '</div>',
                    true
                );
            } catch (error) {
                showMessage(
                    'error',
                    error.message ||
                    'Unable to submit your application. Please check your connection and try again.'
                );
            } finally {
                document.body.classList.remove('is-busy');
                if (submitButton) {
                    submitButton.disabled = false;
                    submitButton.textContent =
                        'Submit Membership Application';
                }
            }
        });

        var applySlncState = initSlncToggle();
        initMembershipCategory(applySlncState);

        window.SLNA_CLEAR_JOIN_FORM_MESSAGE = clearJoinFormMessage;
    }

    function initJoinTabs() {
        var tabButtons = document.querySelectorAll(
            '[data-join-tab]'
        );

        var tabPanels = document.querySelectorAll(
            '.join-tab-panel'
        );

        if (!tabButtons.length) {
            return;
        }

        tabButtons.forEach(function (button) {
            button.addEventListener('click', function () {
                var targetId =
                    button.getAttribute('data-join-tab');

                // Switching to any tab clears state left over from the
                // others, so nothing stale lingers if the visitor comes
                // back to a tab later.
                if (window.SLNA_CLEAR_JOIN_FORM_MESSAGE) {
                    window.SLNA_CLEAR_JOIN_FORM_MESSAGE();
                }

                if (window.SLNA_RESET_STATUS_CHECK) {
                    window.SLNA_RESET_STATUS_CHECK();
                }

                if (window.SLNA_RESET_FIND_MEMBERSHIP) {
                    window.SLNA_RESET_FIND_MEMBERSHIP();
                }

                tabButtons.forEach(function (btn) {
                    var selected =
                        btn === button;

                    btn.classList.toggle(
                        'active',
                        selected
                    );

                    btn.setAttribute(
                        'aria-selected',
                        selected ? 'true' : 'false'
                    );
                });

                tabPanels.forEach(function (panel) {
                    var isTarget =
                        panel.id === targetId;

                    panel.classList.toggle(
                        'active',
                        isTarget
                    );

                    panel.hidden = !isTarget;
                });
            });
        });
    }

    function initStatusCheck() {
        var form = document.getElementById('status-check-form');
        var alertBox = document.getElementById('status-check-alert');
        var resultCard = document.getElementById('status-result-card');

        if (!form || !alertBox || !resultCard) {
            return;
        }

        var referenceInput = document.getElementById(
            'status-reference-number'
        );

        var submitButton = document.getElementById(
            'status-check-submit'
        );

        var resultReference = document.getElementById(
            'status-result-reference'
        );

        var resultBadge = document.getElementById(
            'status-result-badge'
        );

        var resultSubmitted = document.getElementById(
            'status-result-submitted'
        );

        var membershipRow = document.getElementById(
            'status-result-membership-row'
        );

        var membershipNumberEl = document.getElementById(
            'status-result-membership-number'
        );

        var messageBox = document.getElementById(
            'status-result-message-box'
        );

        var messageTitle = document.getElementById(
            'status-result-message-title'
        );

        var messageText = document.getElementById(
            'status-result-message-text'
        );

        var followUpText = document.getElementById(
            'status-result-follow-up'
        );

        function escapeHtml(value) {
            return String(value == null ? '' : value)
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;')
                .replace(/'/g, '&#039;');
        }

        // Same sentence as in the email; the office email and the
        // secretary's phone number become links.
        function renderFollowUp(application) {
            var followUp = application.followUp;

            if (!followUpText) {
                return;
            }

            if (!followUp || !followUp.message) {
                followUpText.hidden = true;
                followUpText.innerHTML = '';
                return;
            }

            var html = escapeHtml(followUp.message);

            if (followUp.email) {
                html = html.replace(
                    escapeHtml(followUp.email),
                    '<a href="mailto:' + escapeHtml(followUp.email) +
                    '?subject=' + encodeURIComponent('Membership application ' + application.referenceNumber) +
                    '">' + escapeHtml(followUp.email) + '</a>'
                );
            }

            if (followUp.phoneDisplay) {
                html = html.replace(
                    escapeHtml(followUp.phoneDisplay),
                    '<a href="tel:' + escapeHtml(followUp.phone) + '">' +
                    escapeHtml(followUp.phoneDisplay) + '</a>'
                );
            }

            followUpText.innerHTML = html;
            followUpText.hidden = false;
        }

        function showAlert(type, message) {
            alertBox.className = 'alert alert-' + type;
            alertBox.textContent = message;
        }

        function clearAlert() {
            alertBox.className = '';
            alertBox.textContent = '';
        }

        function formatDate(value) {
            if (!value) {
                return '—';
            }

            var date = new Date(value);

            if (Number.isNaN(date.getTime())) {
                return value;
            }

            return date.toLocaleDateString('en-GB');
        }

        function statusLabel(status) {
            var labels = {
                pending: 'Pending Review',
                under_review: 'Under Review',
                more_information_required: 'Modification Required',
                approved: 'Approved',
                rejected: 'Rejected'
            };

            return labels[status] || status;
        }

        function resetResultDisplay() {
            resultReference.textContent = '—';

            resultBadge.textContent = '—';
            resultBadge.className = 'application-status';

            resultSubmitted.textContent = '—';

            membershipRow.hidden = true;
            membershipNumberEl.textContent = '—';

            ['status-result-category-row', 'status-result-valid-row'].forEach(function (id) {
                var row = document.getElementById(id);
                if (row) row.hidden = true;
            });

            messageBox.hidden = true;
            messageTitle.textContent = 'Message from SLNA';
            messageText.textContent = '—';

            if (followUpText) {
                followUpText.hidden = true;
                followUpText.innerHTML = '';
            }
        }

        function resetStatusCheckView() {
            clearAlert();

            form.reset();

            resultCard.hidden = true;

            resetResultDisplay();
        }

        function renderResult(application) {
            resetResultDisplay();

            resultReference.textContent = application.referenceNumber;

            resultBadge.textContent = statusLabel(application.status);
            resultBadge.className =
                'application-status status-' + application.status;

            resultSubmitted.textContent = formatDate(
                application.submittedAt
            );

            var categoryRow = document.getElementById('status-result-category-row');
            if (categoryRow && application.categoryLabel) {
                categoryRow.hidden = false;
                document.getElementById('status-result-category').textContent = application.categoryLabel;
            }

            if (
                application.status === 'approved' &&
                application.membershipNumber
            ) {
                membershipRow.hidden = false;
                membershipNumberEl.textContent =
                    application.membershipNumber;

                // Annual memberships (Ordinary / Associate) show their expiry.
                var validRow = document.getElementById('status-result-valid-row');
                if (validRow && application.validUntil) {
                    validRow.hidden = false;
                    document.getElementById('status-result-valid-until').textContent =
                        formatDate(application.validUntil);
                }
            }

            if (application.status === 'rejected') {
                messageBox.hidden = false;

                messageTitle.textContent = 'Application Not Approved';

                messageText.textContent =
                    (application.statusNote
                        ? application.statusNote + '\n\n'
                        : '') +
                    'If you wish to apply again, please submit a new membership application after addressing the feedback above.';
            } else if (
                application.status === 'more_information_required'
            ) {
                messageBox.hidden = false;

                messageTitle.textContent = 'Further Information Required';

                messageText.textContent =
                    application.statusNote ||
                    'SLNA needs more information before your application can be processed.';
            } else {
                messageBox.hidden = true;
            }

            if (!messageBox.hidden) {
                renderFollowUp(application);
            }

            resultCard.hidden = false;

            resultCard.scrollIntoView({
                behavior: 'smooth',
                block: 'center'
            });
        }

        form.addEventListener('submit', async function (event) {
            event.preventDefault();

            clearAlert();
            resultCard.hidden = true;
            resetResultDisplay();

            var referenceNumber = referenceInput.value.trim();

            if (!referenceNumber) {
                showAlert(
                    'error',
                    'Please enter your application reference number or NIC.'
                );
                return;
            }

            var apiBase = SLNA_CONFIG.API_BASE_URL;

            submitButton.disabled = true;
            submitButton.textContent = 'Checking...';

            try {
                var response = await fetch(
                    apiBase +
                    '/membership/applications/status/' +
                    encodeURIComponent(referenceNumber)
                );

                var data = await response.json().catch(function () {
                    return {};
                });

                if (!response.ok) {
                    throw new Error(
                        data.message ||
                        'No application matches that reference number or NIC.'
                    );
                }

                renderResult(data.application);
            } catch (error) {
                showAlert(
                    'error',
                    error.message ||
                    'Could not check the application status. Please try again.'
                );
            } finally {
                submitButton.disabled = false;
                submitButton.textContent = 'Check Status';
            }
        });
        window.SLNA_RESET_STATUS_CHECK = resetStatusCheckView;

        // Opened from the link in an application email
        // (join-slna.html?ref=SLNA-LT-...): switch to the Check Status tab
        // and look the application up straight away.
        var refFromLink = new URLSearchParams(window.location.search).get('ref');

        if (refFromLink) {
            var statusTabButton = document.querySelector(
                '[data-join-tab="tab-status"]'
            );

            if (statusTabButton) {
                statusTabButton.click();
            }

            referenceInput.value = refFromLink.trim();

            if (form.requestSubmit) {
                form.requestSubmit();
            } else {
                form.dispatchEvent(new Event('submit', { cancelable: true }));
            }
        }
    }

    function initFindMembershipNumber() {
        var form = document.getElementById('find-membership-form');
        var alertBox = document.getElementById('find-membership-alert');
        var resultCard = document.getElementById('find-membership-result-card');

        if (!form || !alertBox || !resultCard) {
            return;
        }

        var nicInput = document.getElementById('find-membership-nic');

        var submitButton = document.getElementById(
            'find-membership-submit'
        );

        var resultNumber = document.getElementById(
            'find-membership-result-number'
        );

        var resultName = document.getElementById(
            'find-membership-result-name'
        );

        function showAlert(type, message) {
            alertBox.className = 'alert alert-' + type;
            alertBox.textContent = message;
        }

        function clearAlert() {
            alertBox.className = '';
            alertBox.textContent = '';
        }

        function resetFindMembershipView() {
            clearAlert();

            form.reset();

            resultCard.hidden = true;
            resultNumber.textContent = '—';
            resultName.textContent = '—';
        }

        function renderResult(data) {
            resultNumber.textContent = data.membershipNumber;
            resultName.textContent = data.fullName;

            resultCard.hidden = false;

            resultCard.scrollIntoView({
                behavior: 'smooth',
                block: 'center'
            });
        }

        form.addEventListener('submit', async function (event) {
            event.preventDefault();

            clearAlert();
            resultCard.hidden = true;

            if (!form.checkValidity()) {
                form.reportValidity();
                return;
            }

            var apiBase = SLNA_CONFIG.API_BASE_URL;

            submitButton.disabled = true;
            submitButton.textContent = 'Searching...';

            try {
                var response = await fetch(
                    apiBase + '/membership/find-membership-number',
                    {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json'
                        },
                        body: JSON.stringify({
                            nic: nicInput.value.trim()
                        })
                    }
                );

                var data = await response.json().catch(function () {
                    return {};
                });

                if (!response.ok) {
                    throw new Error(
                        data.message ||
                        'No approved membership was found matching those details.'
                    );
                }

                renderResult(data);
            } catch (error) {
                showAlert(
                    'error',
                    error.message ||
                    'Could not look up your membership number. Please try again.'
                );
            } finally {
                submitButton.disabled = false;
                submitButton.textContent = 'Find Membership Number';
            }
        });
        window.SLNA_RESET_FIND_MEMBERSHIP = resetFindMembershipView;
    }

    function initAll() {
        initJoinForm();
        initJoinTabs();
        initStatusCheck();
        initFindMembershipNumber();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initAll);
    } else {
        initAll();
    }
})();