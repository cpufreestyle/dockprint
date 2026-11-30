// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.20;

interface IDockprintRegistryV1 {
    enum Status {
        Absent,
        Active,
        Revoked
    }

    error AlreadyRegistered(address publisher, bytes32 digest);
    error UnauthorizedPublisher(address caller, address publisher);
    error RegistrationNotFound(address publisher, bytes32 digest);
    error AlreadyRevoked(address publisher, bytes32 digest);
    error InvalidPageSize(uint256 limit);

    event Registered(address indexed publisher, bytes32 indexed digest, uint64 registeredAt);
    event Revoked(address indexed publisher, bytes32 indexed digest, uint64 revokedAt);

    function protocolVersion() external pure returns (uint256 version);

    function register(bytes32 digest) external;

    function revoke(address publisher, bytes32 digest) external;

    function getRegistration(address publisher, bytes32 digest)
        external
        view
        returns (
            Status status,
            uint64 registeredAt,
            uint64 revokedAt,
            uint64 registeredBlock,
            uint64 revokedBlock
        );

    function getPublishers(bytes32 digest, uint256 offset, uint256 limit)
        external
        view
        returns (address[] memory publishers, uint256 total);
}
