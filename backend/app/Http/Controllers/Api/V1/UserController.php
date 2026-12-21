<?php

namespace App\Http\Controllers\Api\V1;

use App\Http\Controllers\Controller;
use App\Models\User;
use App\Support\LegacyDefaultAdministrator;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Validator;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\Rule;

class UserController extends Controller
{
    public function signupRequests(): JsonResponse
    {
        $requests = $this->visibleUsers()
            ->with('roles:id,name,display_name')
            ->where('signup_status', 'pending')
            ->orderBy('signup_requested_at')
            ->get(['id', 'name', 'email', 'phone', 'is_active', 'signup_status', 'signup_requested_at', 'created_at']);

        return response()->json(['status' => 'success', 'data' => $requests]);
    }

    public function reviewSignup(Request $request, string $id): JsonResponse
    {
        $data = $request->validate(['decision' => ['required', Rule::in(['approve', 'reject'])]]);
        $user = $this->visibleUsers()->with('roles')->where('signup_status', 'pending')->findOrFail($id);

        DB::transaction(function () use ($data, $request, $user): void {
            $user->forceFill([
                'is_active' => $data['decision'] === 'approve',
                'signup_status' => $data['decision'] === 'approve' ? 'approved' : 'rejected',
                'signup_reviewed_by' => $request->user()->id,
                'signup_reviewed_at' => now(),
            ])->save();

            if ($data['decision'] === 'reject') {
                $user->delete();
            }
        });

        return response()->json([
            'status' => 'success',
            'message' => $data['decision'] === 'approve'
                ? 'Staff signup approved. The employee can now sign in.'
                : 'Staff signup rejected and removed from the approval queue.',
        ]);
    }

    /**
     * Display a listing of users
     */
    public function index(Request $request): JsonResponse
    {
        $perPage = $request->input('per_page', 15);
        $search = $request->input('search');
        
        $query = $this->visibleUsers()->with('roles');
        
        if ($search) {
            $query->where(function($q) use ($search) {
                $q->where('name', 'ilike', "%{$search}%")
                  ->orWhere('email', 'ilike', "%{$search}%");
            });
        }
        
        $users = $query->paginate($perPage);
        
        return response()->json([
            'status' => 'success',
            'data' => $users->items(),
            'meta' => [
                'current_page' => $users->currentPage(),
                'from' => $users->firstItem(),
                'last_page' => $users->lastPage(),
                'per_page' => $users->perPage(),
                'to' => $users->lastItem(),
                'total' => $users->total(),
            ],
        ]);
    }

    /**
     * Store a newly created user
     */
    public function store(Request $request): JsonResponse
    {
        $validator = Validator::make($request->all(), [
            'name' => 'required|string|max:255',
            'email' => [
                'required', 'string', 'email', 'max:255',
                Rule::unique('users', 'email')->where(fn ($query) => $query
                    ->where('is_active', true)
                    ->whereNull('deleted_at')),
            ],
            'phone' => 'nullable|string|max:20',
            'password' => 'required|string|min:8|confirmed',
            'roles' => 'required|array',
            'roles.*' => 'exists:roles,name',
            'is_active' => 'boolean',
        ]);

        if ($validator->fails()) {
            return response()->json([
                'status' => 'error',
                'message' => 'Validation failed',
                'errors' => $validator->errors(),
            ], 422);
        }

        if (LegacyDefaultAdministrator::isReservedEmail($request->input('email'))) {
            return $this->legacyAccountResponse();
        }

        $user = User::create([
            'name' => $request->name,
            'email' => $request->email,
            'phone' => $request->phone,
            'password' => Hash::make($request->password),
            'is_active' => $request->input('is_active', true),
            'signup_status' => 'approved',
            'signup_reviewed_by' => $request->user()->id,
            'signup_reviewed_at' => now(),
        ]);

        // Assign roles
        $user->syncRoles($request->roles);

        return response()->json([
            'status' => 'success',
            'message' => 'User created successfully',
            'data' => [
                'id' => $user->id,
                'name' => $user->name,
                'email' => $user->email,
                'phone' => $user->phone,
                'is_active' => $user->is_active,
                'roles' => $user->roles->pluck('name'),
            ],
        ], 201);
    }

    /**
     * Display the specified user
     */
    public function show(string $id): JsonResponse
    {
        $user = $this->visibleUsers()->with('roles.permissions')->findOrFail($id);
        
        return response()->json([
            'status' => 'success',
            'data' => [
                'id' => $user->id,
                'name' => $user->name,
                'email' => $user->email,
                'phone' => $user->phone,
                'is_active' => $user->is_active,
                'last_login_at' => $user->last_login_at,
                'email_verified_at' => $user->email_verified_at,
                'created_at' => $user->created_at,
                'updated_at' => $user->updated_at,
                'roles' => $user->roles->map(function ($role) {
                    return [
                        'id' => $role->id,
                        'name' => $role->name,
                        'display_name' => $role->display_name,
                    ];
                }),
                'permissions' => collect($user->permissions())->pluck('name'),
            ],
        ]);
    }

    /**
     * Update the specified user
     */
    public function update(Request $request, string $id): JsonResponse
    {
        $user = $this->visibleUsers()->findOrFail($id);
        
        $validator = Validator::make($request->all(), [
            'name' => 'sometimes|required|string|max:255',
            'email' => [
                'sometimes', 'required', 'string', 'email', 'max:255',
                Rule::unique('users', 'email')->ignore($id)->where(fn ($query) => $query
                    ->where('is_active', true)
                    ->whereNull('deleted_at')),
            ],
            'phone' => 'nullable|string|max:20',
            'password' => 'nullable|string|min:8|confirmed',
            'is_active' => 'boolean',
            'roles' => 'sometimes|required|array|min:1',
            'roles.*' => 'exists:roles,name',
        ]);

        if ($validator->fails()) {
            return response()->json([
                'status' => 'error',
                'message' => 'Validation failed',
                'errors' => $validator->errors(),
            ], 422);
        }

        if ($request->has('email') && LegacyDefaultAdministrator::isReservedEmail($request->input('email'))) {
            return $this->legacyAccountResponse();
        }

        $data = $request->only(['name', 'email', 'phone', 'is_active']);

        if ($request->boolean('is_active') && $user->signup_status === 'pending') {
            $data['signup_status'] = 'approved';
            $data['signup_reviewed_by'] = $request->user()->id;
            $data['signup_reviewed_at'] = now();
        }

        if ($request->has('roles') && $request->user()->id === $user->id) {
            $currentRoles = $user->roles()->pluck('name')->sort()->values()->all();
            $requestedRoles = collect($request->input('roles'))->sort()->values()->all();
            if ($currentRoles !== $requestedRoles) {
                return response()->json([
                    'status' => 'error',
                    'message' => 'You cannot modify your own roles. Edit your profile fields without changing the role selection.',
                ], 403);
            }
        }
        
        if ($request->filled('password')) {
            $data['password'] = Hash::make($request->password);
        }

        $user->update($data);
        if ($request->has('roles')) {
            $user->syncRoles($request->input('roles'));
        }
        $user->load('roles');

        return response()->json([
            'status' => 'success',
            'message' => 'User updated successfully',
            'data' => [
                'id' => $user->id,
                'name' => $user->name,
                'email' => $user->email,
                'phone' => $user->phone,
                'is_active' => $user->is_active,
                'roles' => $user->roles->pluck('name'),
            ],
        ]);
    }

    /**
     * Remove the specified user
     */
    public function destroy(Request $request, string $id): JsonResponse
    {
        // This controller-level check deliberately duplicates the route guard.
        // A future route change must never let an administrator or staff member
        // delete a user account.
        if (!$request->user()?->hasRole('super_admin')) {
            return response()->json([
                'status' => 'error',
                'message' => 'Only the Super Administrator can delete user accounts.',
            ], 403);
        }

        $user = $this->visibleUsers()->with('roles')->findOrFail($id);
        
        // Prevent deleting own account
        if ($user->id === auth()->id()) {
            return response()->json([
                'status' => 'error',
                'message' => 'You cannot delete your own account',
            ], 403);
        }

        if ($user->hasRole('super_admin')) {
            $otherActiveSuperAdministrators = User::query()
                ->where('id', '!=', $user->id)
                ->where('is_active', true)
                ->whereHas('roles', fn ($query) => $query->where('name', 'super_admin'))
                ->exists();

            if (! $otherActiveSuperAdministrators) {
                return response()->json([
                    'status' => 'error',
                    'message' => 'The last active Super Administrator cannot be deleted. Assign another active Super Administrator first.',
                ], 422);
            }
        }
        
        // Staff users can own immutable financial, security, messaging, and
        // cleanup audit records. Soft deletion removes login and UI access
        // without destroying that historical accountability or violating the
        // database foreign keys protecting it.
        $user->update(['is_active' => false]);
        $user->delete();

        return response()->json([
            'status' => 'success',
            'message' => 'User access removed successfully. Historical audit records were preserved.',
        ]);
    }

    /**
     * Assign roles to a user
     */
    /**
     * Assign roles to user (admin only, prevent self-escalation)
     */
    public function assignRoles(Request $request, string $id): JsonResponse
    {
        // Prevent users from modifying their own roles
        if ($request->user()->id === $id) {
            return response()->json([
                'status' => 'error',
                'message' => 'You cannot modify your own roles. Contact another administrator.',
            ], 403);
        }

        // Verify the authenticated user has permission to assign roles
        if (!$request->user()->hasAnyRole(['admin', 'super_admin'])) {
            return response()->json([
                'status' => 'error',
                'message' => 'Unauthorized. Only administrators can assign roles.',
            ], 403);
        }

        $validator = Validator::make($request->all(), [
            'roles' => 'required|array',
            'roles.*' => 'exists:roles,name',
        ]);

        if ($validator->fails()) {
            return response()->json([
                'status' => 'error',
                'message' => 'Validation failed',
                'errors' => $validator->errors(),
            ], 422);
        }

        $user = $this->visibleUsers()->findOrFail($id);
        
        // Prevent assigning super_admin role unless requester is super_admin
        $requestedRoles = $request->roles;
        if (in_array('super_admin', $requestedRoles) && !$request->user()->hasRole('super_admin')) {
            return response()->json([
                'status' => 'error',
                'message' => 'Only super administrators can assign the super_admin role.',
            ], 403);
        }
        
        $user->syncRoles($request->roles);

        return response()->json([
            'status' => 'success',
            'message' => 'Roles assigned successfully',
            'data' => [
                'user_id' => $user->id,
                'roles' => $user->roles->pluck('name'),
            ],
        ]);
    }

    private function visibleUsers()
    {
        return User::query()->whereRaw('LOWER(email) <> ?', [LegacyDefaultAdministrator::EMAIL]);
    }

    private function legacyAccountResponse(): JsonResponse
    {
        return response()->json([
            'status' => 'error',
            'message' => 'The legacy development administrator account is permanently retired and cannot be created or restored.',
        ], 422);
    }
}
